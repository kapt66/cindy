import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import {
  formatMekaReviewTitle, resolveMekaReviewRepoKind,
  type MekaReviewCandidateRepo, type MekaReviewFileDiffRequest, type MekaReviewFileDiffResponse,
  type MekaReviewScopeAnalyzeRequest, type MekaReviewScopeAnalyzeResult, type MekaReviewSubmitBridge,
} from '../../shared/meka-review-submit.js';
import type { MekaP4CandidateChanges, MekaP4CandidateWorkspaces } from '../cindy-brain/mekaP4Slot.js';
import { analyzeMekaReviewScope, type MekaReviewScopeAnalyzerDeps } from './mekaReviewScopeAnalyzer.js';

type RepoIdentity = Pick<MekaReviewCandidateRepo, 'targetType' | 'repoKey' | 'targetKey'>;
type ReviewOperations = Omit<MekaReviewSubmitBridge, 'onOpenRequested' | 'analyzeScope'> & {
  analyzeScope(input: Omit<MekaReviewScopeAnalyzeRequest, 'candidates'> & { candidates: RepoIdentity[] }): Promise<MekaReviewScopeAnalyzeResult>;
};
type RequestContext = { signal: AbortSignal; beforeDispatch(): void };

export interface MekaReviewSubmitServiceDeps {
  scopeKey(): string | null;
  request(route: string, context: RequestContext, body?: unknown): Promise<unknown>;
  readOrigin(sessionId: string, context: RequestContext): Promise<{ projectKey?: string | null }>;
  checkAvailability?(sessionId: string, context: RequestContext): Promise<boolean>;
  collectCandidateWorkspaces(sessionId: string, context: RequestContext): Promise<MekaP4CandidateWorkspaces | null>;
  scanCandidateChanges(sessionId: string, directories: string[], context: RequestContext): Promise<MekaP4CandidateChanges | null>;
  readCandidateDiff(originSessionId: string, candidate: MekaReviewCandidateRepo, filePath: string,
    context: RequestContext): Promise<MekaReviewFileDiffResponse>;
  scopeAnalyzerDeps(sessionId: string, context: RequestContext): Omit<MekaReviewScopeAnalyzerDeps, 'readCandidateFileDiff'>;
  notifySubmitted(context: RequestContext): void;
}

const jiraSearchSchema = z.object({
  projectKey: z.string(), source: z.enum(['live', 'cache']),
  items: z.array(z.object({
    key: z.string(), summary: z.string(), status: z.string(), statusCategory: z.string().nullish(),
    issueType: z.string().nullish(), assignee: z.string().nullish(), url: z.string().nullish(),
    tracked: z.boolean().optional(), stale: z.boolean().optional(), description: z.string().nullish(),
  })),
});
const peopleSchema = z.object({ items: z.array(z.object({
  id: z.union([z.string(), z.number()]).transform(String), name: z.string(), email: z.string(),
  assignee: z.string().nullish(), disciplines: z.array(z.string()).nullish().transform(value => value ?? undefined),
})) });
const candidateSchema = z.object({
  targetType: z.enum(['local_p4', 'psb_remote_git']), repoKey: z.string(), targetKey: z.string(), displayName: z.string(),
  depotRoot: z.string().nullish(), p4Client: z.string().nullish(), workspaceId: z.string().nullish(),
  repositoryId: z.string().nullish(), remoteProjectId: z.string().nullish(), rootCheckout: z.boolean().optional(),
  sourceKind: z.enum(['main_session', 'orca_worker', 'account_remote_workspace', 'account_remote_project']),
  sessionId: z.string(), sourceSessionIds: z.array(z.string()),
  vcsState: z.enum(['ready', 'stale', 'never_checked', 'scanning', 'local_pending']).optional(),
  scanError: z.string().nullish(),
  hasChanges: z.boolean().optional(),
  changedFiles: z.array(z.object({ path: z.string(), action: z.enum(['add', 'edit', 'delete']), binary: z.boolean().optional() })).default([]),
  existingActiveRun: z.object({ runId: z.string(), pipelineStage: z.string(), revision: z.number().int() }).nullish(),
});
const candidatesSchema = z.object({
  batchId: z.string().min(1).nullable(), projectKey: z.string(), jiraKey: z.string().nullish(),
  candidates: z.array(candidateSchema), warnings: z.array(z.string()).optional(),
});
const batchSchema = z.object({
  batchId: z.string(), submitTitle: z.string().optional(),
  runs: z.array(z.object({
    run: z.object({ id: z.string(), repoKey: z.string(), targetKey: z.string(), pipelineStage: z.string() }), attached: z.boolean(),
  })),
});

const jiraKeyPattern = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u;
const maxDiffBytes = 128 * 1024;
const aborted = (): MekaReviewScopeAnalyzeResult => ({ ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] });
const repoIdentity = (row: RepoIdentity) =>
  JSON.stringify([row.targetType, row.repoKey, row.targetKey]);
const wireDirectory = (value: string) => /^(?:[A-Za-z]:|\\\\)/u.test(value) ? value.replaceAll('\\', '/') : value;
const directoryKey = (value: string) => process.platform === 'win32' ? wireDirectory(value).toLowerCase() : value;

function boundedDiff(result: MekaReviewFileDiffResponse): MekaReviewFileDiffResponse {
  if (result.binary || /\0|^(?:Binary files .* differ|GIT binary patch)$/mu.test(result.diff)) {
    return { diff: '', binary: true };
  }
  const bytes = Buffer.from(result.diff, 'utf8');
  if (bytes.length <= maxDiffBytes) return result;
  return { diff: new TextDecoder().decode(bytes.subarray(0, maxDiffBytes), { stream: true }), truncated: true };
}

export function createMekaReviewSubmitService(deps: MekaReviewSubmitServiceDeps, options?: { shared?: boolean }): ReviewOperations & { dispose(): void } {
  const requests = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const discovered = new Map<string, { scope: string; candidates: MekaReviewCandidateRepo[] }>();
  const visibleTarget = (row: RepoIdentity) => options?.shared && row.targetType === 'local_p4'
    ? 'p4:' + createHash('sha256').update(repoIdentity(row)).digest('hex') : row.targetKey;
  const selectionIdentity = (row: RepoIdentity) => repoIdentity({ ...row, targetKey: visibleTarget(row) });
  function visibleCandidate(candidate: MekaReviewCandidateRepo): MekaReviewCandidateRepo {
    if (!options?.shared) return candidate;
    const { canonicalDir: _directory, depotRoot: _depot, p4Client: _client, ...visible } = candidate;
    return { ...visible, targetKey: visibleTarget(candidate) };
  }

  function context(controller?: AbortController) {
    const scope = deps.scopeKey();
    if (!scope) throw new Error('PSB account authorization is unavailable');
    const signal = controller ? AbortSignal.any([controller.signal, lifecycle.signal]) : lifecycle.signal;
    return { scope, signal, beforeDispatch() {
      signal.throwIfAborted();
      if (deps.scopeKey() !== scope) throw new DOMException('Review account changed', 'AbortError');
    } };
  }

  async function withRequest<T>(id: string | undefined, operation: (ctx: ReturnType<typeof context>) => Promise<T>) {
    if (!id) return operation(context());
    requests.get(id)?.abort();
    const controller = new AbortController();
    requests.set(id, controller);
    try { return await operation(context(controller)); }
    finally { if (requests.get(id) === controller) requests.delete(id); }
  }

  async function resolveCandidates(params: Parameters<ReviewOperations['listCandidates']>[0], ctx: RequestContext) {
    const { sessionId } = params;
    const jiraKey = params.jiraKey?.trim().toUpperCase() || undefined;
    if (jiraKey && !jiraKeyPattern.test(jiraKey)) throw new Error('Invalid Jira issue key');
    const [{ projectKey: originProject }, source] = await Promise.all([
      deps.readOrigin(sessionId, ctx), deps.collectCandidateWorkspaces(sessionId, ctx),
    ]);
    ctx.beforeDispatch();
    if (!source || source.originSessionId !== sessionId) throw new Error('Review origin is unavailable');
    const projectKey = jiraKey?.slice(0, jiraKey.lastIndexOf('-')) || originProject?.trim().toUpperCase() ||
      jiraSearchSchema.parse(await deps.request('/api/submissions/jira/issues', ctx)).projectKey;
    if (!projectKey) throw new Error('Jira project is unavailable for this session');
    const locals = source.localCandidates.slice(0, 32);
    const localsByDir = new Map(locals.map(row => [directoryKey(row.canonicalDir), row]));
    const scans = new Map<string, MekaP4CandidateChanges['results'][number]>();
    for (let offset = 0; offset < locals.length; offset += 16) {
      const directories = locals.slice(offset, offset + 16).map(row => row.canonicalDir);
      const scan = await deps.scanCandidateChanges(sessionId, directories, ctx).catch(error => {
        ctx.beforeDispatch();
        if (error instanceof Error && error.name === 'AbortError') throw error;
        return null;
      });
      if (scan?.originSessionId === sessionId) {
        for (const row of scan.results) scans.set(directoryKey(row.directory), row);
      }
    }
    ctx.beforeDispatch();
    const resolved = candidatesSchema.parse(await deps.request('/api/auto-review/candidates/resolve', ctx, {
      projectKey, jiraKey, originSessionId: sessionId,
      localCandidates: locals.map(({ sourceKind, sessionId: sourceSessionId, canonicalDir }) => {
        const scan = scans.get(directoryKey(canonicalDir));
        return { sourceKind, sessionId: sourceSessionId, canonicalDir: wireDirectory(canonicalDir),
          p4Client: scan?.p4Client, p4DepotRoot: scan?.p4DepotRoot };
      }),
      linkedRemoteWorkspaces: source.linkedRemoteWorkspaces.slice(0, 32).map(({ sourceKind, sessionId, psbSessionId, workspaceId }) =>
        ({ sourceKind, sessionId, psbSessionId, workspaceId })),
      includeAccountRemoteWorkspaces: !options?.shared, refreshRemoteVcs: params.refreshRemoteVcs === true,
    }));
    ctx.beforeDispatch();
    if (resolved.projectKey !== projectKey || (jiraKey && resolved.jiraKey !== jiraKey)) throw new Error('Invalid PSB review candidates');
    const warnings = [...(resolved.warnings ?? [])];
    const candidates = new Map<string, MekaReviewCandidateRepo>();
    const returnedLocalDirectories = new Set<string>();
    const localScanError = (scan: MekaP4CandidateChanges['results'][number] | undefined) =>
      scan ? scan.error || null : 'Unable to scan a local P4 workspace';
    for (const row of resolved.candidates) {
      if (options?.shared && (row.sourceKind === 'account_remote_project' ||
          (row.targetType === 'psb_remote_git' && !source.linkedRemoteWorkspaces.some(link => link.workspaceId === row.workspaceId)))) continue;
      const kind = resolveMekaReviewRepoKind(row.targetType, row.rootCheckout);
      let candidate: MekaReviewCandidateRepo = { ...row, repoKind: kind, hasChanges: row.hasChanges ?? row.changedFiles.length > 0 };
      if (row.targetType === 'local_p4') {
        const key = directoryKey(row.targetKey);
        const local = localsByDir.get(key);
        if (!local) continue;
        returnedLocalDirectories.add(key);
        const scan = scans.get(key);
        const scanError = localScanError(scan);
        if (scanError) warnings.push('Unable to scan a local P4 workspace');
        const changedFiles = scanError ? [] : scan?.files.map(file => ({ path: file.path, action: file.action, binary: file.isBinary })) ?? [];
        candidate = { ...candidate, ...local, p4Client: scan?.p4Client ?? row.p4Client,
          depotRoot: row.depotRoot ?? scan?.p4DepotRoot, displayName: path.basename(local.canonicalDir) || row.displayName,
          scanError, vcsState: scanError ? 'local_pending' : 'ready', hasChanges: changedFiles.length > 0, changedFiles };
      } else if (row.sourceKind === 'account_remote_project') {
        candidate.remoteProjectId = row.remoteProjectId ?? /^psb-proj:(.+)$/u.exec(row.targetKey)?.[1];
      } else {
        const linked = source.linkedRemoteWorkspaces.find(entry => entry.workspaceId === row.workspaceId);
        if (linked) candidate.sourceSessionIds = [...new Set([...row.sourceSessionIds, ...linked.sourceSessionIds])];
      }
      candidates.set(repoIdentity(candidate), candidate);
    }
    for (const [key, local] of localsByDir) {
      const scanError = localScanError(scans.get(key));
      if (!scanError || returnedLocalDirectories.has(key)) continue;
      const candidate: MekaReviewCandidateRepo = {
        ...local, targetType: 'local_p4', repoKind: 'p4', targetKey: local.canonicalDir,
        repoKey: 'p4:unresolved:' + createHash('sha256').update(key).digest('hex'),
        displayName: path.basename(local.canonicalDir) || 'P4',
        scanError, vcsState: 'local_pending', hasChanges: false, changedFiles: [],
      };
      candidates.set(repoIdentity(candidate), candidate);
      warnings.push('Unable to scan a local P4 workspace');
    }
    return { deviceId: source.deviceId, projectKey, batchId: resolved.batchId, candidates: [...candidates.values()], warnings };
  }

  function lookupDiff(params: MekaReviewFileDiffRequest, scope: string) {
    for (const [originSessionId, list] of discovered) {
      if (list.scope !== scope) continue;
      const candidate = list.candidates.find(row => selectionIdentity(row) === repoIdentity(params) &&
        (params.sessionId === originSessionId || (!options?.shared && row.sourceSessionIds.includes(params.sessionId))) &&
        row.changedFiles.some(file => file.path === params.filePath));
      if (candidate) return { originSessionId, candidate };
    }
    throw new Error('Review file is outside the current candidate scope');
  }

  async function readDiff(originSessionId: string, candidate: MekaReviewCandidateRepo, filePath: string, ctx: RequestContext) {
    ctx.beforeDispatch();
    const file = candidate.changedFiles.find(file => file.path === filePath);
    if (!file) throw new Error('Review file is outside the current candidate scope');
    if (file.binary) return { diff: '', binary: true };
    await deps.readOrigin(originSessionId, ctx);
    ctx.beforeDispatch();
    const result = await deps.readCandidateDiff(originSessionId, candidate, filePath, ctx);
    ctx.beforeDispatch();
    return boundedDiff(result);
  }

  return {
    async availability({ sessionId }) {
      try {
        const ctx = context();
        const available = deps.checkAvailability ? await deps.checkAvailability(sessionId, ctx) : Boolean(await deps.readOrigin(sessionId, ctx));
        ctx.beforeDispatch();
        return { available };
      } catch { return { available: false }; }
    },
    searchJira: params => withRequest(params.requestId, async ctx => {
      const query = new URLSearchParams();
      if (params.query?.trim()) query.set('q', params.query.trim());
      if (params.projectKey?.trim()) query.set('projectKey', params.projectKey.trim().toUpperCase());
      const result = jiraSearchSchema.parse(await deps.request('/api/submissions/jira/issues?' + query, ctx));
      ctx.beforeDispatch();
      return result;
    }),
    async listReviewers() {
      const ctx = context();
      const result = peopleSchema.parse(await deps.request('/api/people?discipline=program', ctx));
      ctx.beforeDispatch();
      return { items: result.items.filter(person => person.disciplines?.includes('program')) };
    },
    async listCandidates(params) {
      const ctx = context();
      const { projectKey, batchId, candidates, warnings } = await resolveCandidates(params, ctx);
      ctx.beforeDispatch();
      discovered.delete(params.sessionId);
      discovered.set(params.sessionId, { scope: ctx.scope, candidates });
      if (discovered.size > 32) discovered.delete(discovered.keys().next().value!);
      return { projectKey, batchId, candidates: candidates.map(visibleCandidate), warnings };
    },
    readFileDiff(params) {
      const ctx = context();
      const { originSessionId, candidate } = lookupDiff(params, ctx.scope);
      return readDiff(originSessionId, candidate, params.filePath, ctx);
    },
    analyzeScope: params => withRequest(params.requestId, async ctx => {
      try {
        await deps.readOrigin(params.sessionId, ctx);
        ctx.beforeDispatch();
        const list = discovered.get(params.sessionId);
        const allowed = list?.scope === ctx.scope ? list.candidates : [];
        const selected = new Set(params.candidates.map(repoIdentity));
        const candidates = allowed.filter(row => selected.has(selectionIdentity(row)));
        const result = await analyzeMekaReviewScope({ ...params, candidates }, {
          ...deps.scopeAnalyzerDeps(params.sessionId, ctx),
          readCandidateFileDiff: async (candidate, filePath) => (await readDiff(params.sessionId, candidate, filePath, ctx)).diff,
        }, ctx.signal);
        ctx.beforeDispatch();
        if (!options?.shared) return result;
        const targetKeys = new Map(candidates.map(row => [row.targetKey, visibleTarget(row)]));
        return { ...result, repos: result.repos.map(row => ({ ...row, targetKey: targetKeys.get(row.targetKey) ?? row.targetKey })) };
      } catch (error) {
        if (ctx.signal.aborted || deps.scopeKey() !== ctx.scope) return aborted();
        throw error;
      }
    }),
    async cancel({ requestId }) {
      const request = requests.get(requestId);
      request?.abort();
      return { cancelled: Boolean(request) };
    },
    async submitBatch(params) {
      const ctx = context();
      const jiraKey = params.jiraKey.trim().toUpperCase();
      if (!jiraKeyPattern.test(jiraKey)) throw new Error('Invalid Jira issue key');
      const { projectKey, batchId, candidates, deviceId } = await resolveCandidates({ sessionId: params.originSessionId, jiraKey }, ctx);
      if (!batchId || !batchId.trim()) throw new Error('PSB did not issue a review batch ID');
      const byIdentity = new Map(candidates.map(row => [selectionIdentity(row), row]));
      const submitted = new Set<string>();
      const submitTitle = formatMekaReviewTitle({ ...params, jiraKey, description: params.items[0]?.description });
      const items = params.items.map(item => {
        const identity = repoIdentity(item);
        const candidate = byIdentity.get(identity);
        if (!candidate || submitted.has(identity) || candidate.sessionId !== item.sessionId || candidate.sourceKind !== item.sourceKind) {
          throw new Error('Review repository is outside the current candidate scope');
        }
        submitted.add(identity);
        const files = new Set(candidate.changedFiles.map(file => file.path));
        const selectedPaths = [...new Set(item.selectedPaths)];
        if (!selectedPaths.length || selectedPaths.some(file => !files.has(file))) throw new Error('Review file selection changed');
        const { targetType, targetKey, repoKey, sourceKind, sessionId, workspaceId, repositoryId, rootCheckout, displayName } = candidate;
        return { targetType, targetKey, repoKey, sourceKind, sessionId, workspaceId: workspaceId ?? undefined,
          repositoryId: repositoryId ?? undefined, rootCheckout, displayName, selectedPaths,
          description: targetType === 'local_p4' ? submitTitle : item.description,
          idempotencyKey: 'batch:' + createHash('sha256').update(JSON.stringify([batchId, repoKey, targetKey])).digest('hex'),
          ...(targetType === 'local_p4' ? { bindLocalSession: true } : {}),
        };
      });
      ctx.beforeDispatch();
      const result = batchSchema.parse(await deps.request('/api/auto-review/runs/batch', ctx, {
        batchId, projectKey, jiraKey, jiraTitle: params.jiraTitle, submitSummary: params.submitSummary, submitTitle,
        reviewers: params.reviewers, autoMerge: Boolean(params.autoMerge), originSessionId: params.originSessionId, sourceDeviceId: deviceId || undefined, items,
      }));
      ctx.beforeDispatch();
      if (result.batchId !== batchId || result.runs.length !== items.length) throw new Error('Invalid PSB review batch receipt');
      // The server already accepted the batch. A transient plugin failure cannot turn it into a failed submission.
      try { deps.notifySubmitted(ctx); } catch { /* The plugin's regular polling will reconcile the board. */ }
      const runs = result.runs.map(({ run, attached }) => {
        const item = items.find(row => row.repoKey === run.repoKey && row.targetKey === run.targetKey);
        if (options?.shared && !item) throw new Error('Invalid PSB review batch receipt');
        return { runId: run.id, repoKey: run.repoKey, targetKey: item ? visibleTarget(item) : run.targetKey,
          attached, pipelineStage: run.pipelineStage };
      });
      return { batchId, submitTitle: result.submitTitle ?? submitTitle, runs };
    },
    dispose() {
      lifecycle.abort();
      discovered.clear();
    },
  };
}
