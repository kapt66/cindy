import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { parseMcprRemoteHostId, type MekaRouterInstance } from '../../shared/meka-router.js';
import { readMekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { isSafeBranchBaseRef } from '../../shared/reviewBranchRef.js';

export interface MekaSubmitWorkspace {
  directory?: string;
  projectId?: string;
  instances: readonly Pick<MekaRouterInstance, 'id' | 'instanceId' | 'available' | 'workingDir'>[];
  gitError?: string;
}

export interface MekaP4SubmitInput {
  mode: 'review';
  files: readonly string[];
  changelist?: number | 'default' | 'unassigned';
  expectedReviewId?: number;
  message: string;
  reviewers?: readonly string[];
}

export interface MekaGitSubmitInput {
  instanceId: string;
  submodulePath?: string;
  type?: string;
  branch?: string;
  expectedMergeRequestUrl?: string;
  paths: readonly string[];
  message: string;
}

export interface MekaGitSubmitRead {
  status: unknown;
  root: unknown;
  submodules: readonly { path: string; reply: unknown }[];
}

export interface MekaSubmitWorkspacePorts {
  resolveSessionWorkspace(sessionId: string): Promise<MekaSubmitWorkspace | null>;
  readP4Status(sessionId: string, directory: string): Promise<unknown>;
  executeP4Submit(sessionId: string, args: MekaP4SubmitInput): Promise<unknown>;
  readGitSubmitFacts(projectId: string, instanceId: string): Promise<MekaGitSubmitRead>;
  executeGitSubmit(projectId: string, input: MekaGitSubmitInput): Promise<unknown>;
}

type MekaRecord = Record<string, unknown>;
type MekaP4Changelist = number | 'default' | 'unassigned';
type MekaSource = { available: boolean; error?: string; warnings: string[] };

export interface MekaSubmitFile {
  /** Exact executor path, absolute for P4 and repository-relative for Git. */
  path: string;
  relativePath: string;
  action?: string;
  previousPath?: string;
  gitlink?: true;
  staged?: true;
  touchedBySession?: true;
  selected: boolean;
}

type MekaInventoryFile = Omit<MekaSubmitFile, 'selected' | 'touchedBySession'>;
type MekaP4Facts = MekaSource & {
  directory: string;
  files: Array<MekaInventoryFile & { changelist: MekaP4Changelist }>;
  changelists: Partial<Record<number, { description: string; jiraKeys: string[]; verified: boolean; exactFileCount?: number }>>;
};
type MekaGitRepoFacts = MekaSource & { submodulePath?: string; files: MekaInventoryFile[] };
type MekaGitLastSubmit = {
  branch?: string; targetBranch?: string; commitSha?: string; shortSha?: string; mergeRequestUrl?: string; submittedAt?: number | string;
};
type MekaGitFacts = MekaSource & {
  projectId: string;
  instanceId: string;
  directory?: string;
  policy: { allowedTypes?: string[]; targetBranch?: string };
  current: { branch?: string; lastSubmit?: MekaGitLastSubmit };
  capabilities?: { submoduleSubmit?: boolean; refreshSubmodules?: boolean; dryRun?: boolean };
  workspaceBusy?: boolean;
  activeTurnCount?: number;
  registeredSubmodules: string[];
  repositories: MekaGitRepoFacts[];
};

export interface MekaSubmitWorkspaceFacts {
  workspace: MekaSubmitWorkspace | null;
  error?: string;
  p4?: MekaP4Facts;
  git: MekaGitFacts[];
}

type MekaSubmitTargetBase = {
  id: string;
  label: string;
  files: MekaSubmitFile[];
  skipped?: true;
  skipReason?: string;
  autoMatchedReason?: string;
  waiting?: true;
  waitingReason?: string;
  waitingOnSubmodules?: string[];
  completed?: true;
};

export type MekaSubmitTarget = MekaSubmitTargetBase & (
  | { kind: 'p4'; directory: string; changelist: MekaP4Changelist; description?: string }
  | { kind: 'git' | 'git-submodule'; projectId: string; instanceId: string; submodulePath?: string;
      registeredSubmodules: readonly string[] }
);

type MekaGitPushFacts = { pushed?: true; branch?: string; commitSha?: string; shortSha?: string; mergeRequestUrl?: string };

export type MekaExecutorOutcome =
  | { status: 'completed'; provider: 'p4'; reviewId: number; reviewUrl: string; changeList?: number | string }
  | { status: 'completed'; provider: 'gitlab'; mergeRequestUrl: string; branch?: string; shortSha?: string }
  | { status: 'failed'; code: string; message: string; reasonHint?: string }
  | ({ status: 'unknown'; code: string; message: string; retryable: false } & MekaGitPushFacts);

const mekaFileLimit = 500;
const mekaSubmoduleReadLimit = 8;
const mekaRecord = (value: unknown): MekaRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as MekaRecord : undefined;
const mekaText = (value: unknown, limit = 2000): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value : undefined;
const mekaCompare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const mekaArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const mekaNumber = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : undefined;
};

function mekaSubmitTimestamp(value: unknown): number | string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : undefined;
  }
  const text = mekaText(value, 64);
  if (!text || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?$/.test(text) ||
      !Number.isFinite(Date.parse(text))) return;
  // Round-trip the calendar date without the timestamp's offset. Date.parse
  // alone accepts some nonexistent dates and normalizes them into the next month.
  const date = text.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  if (Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === date) return text;
}

function mekaRelativePath(value: unknown): string | undefined {
  const text = mekaText(value);
  if (!text || text.includes('\\') || /^[a-z]:/i.test(text) ||
      text.split('/').some(part => !part || part === '.' || part === '..' || /^\.git(?:$|[:~])/i.test(part))) return;
  return text;
}

function mekaGitPath(value: unknown): string | undefined {
  const relative = mekaRelativePath(value);
  // The submit runtime normalizes whitespace and uses Git pathspecs. Only
  // values that remain one exact path through both layers enter an approval.
  return relative && relative === relative.trim() && !relative.startsWith(':') &&
    !/[*?\[\]]/.test(relative) ? relative : undefined;
}

function mekaAbsolutePath(value: unknown, root = false): string | undefined {
  const text = mekaText(value);
  if (!text) return;
  const windows = /^[a-z]:[\\/]/i.test(text);
  const normalized = windows ? text.replace(/\\/g, '/') : text;
  if (!windows && (!normalized.startsWith('/') || normalized.startsWith('//'))) return;
  const anchor = windows ? normalized.slice(0, 3) : '/';
  const tail = normalized.slice(anchor.length);
  const rest = root ? tail.replace(/\/$/, '') : tail;
  if (!rest && root) return anchor;
  if (!mekaRelativePath(rest)) return;
  if (windows && rest.split('/').some(part => /[<>:"|?*]|[ .]$/.test(part) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) return;
  return anchor + rest;
}

function mekaP4Relative(directory: string, candidate: unknown): string | undefined {
  const base = mekaAbsolutePath(directory, true);
  const file = mekaAbsolutePath(candidate);
  if (!base || !file) return;
  const prefix = base.endsWith('/') ? base : base + '/';
  const windows = /^[a-z]:/i.test(base);
  if (!(windows ? file.toLowerCase().startsWith(prefix.toLowerCase()) : file.startsWith(prefix))) return;
  return mekaRelativePath(file.slice(prefix.length));
}

function mekaSameDirectory(left: string, right: unknown): boolean {
  const a = mekaAbsolutePath(left, true);
  const b = mekaAbsolutePath(right, true);
  return !!a && !!b && (/^[a-z]:/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
}

const mekaSubmitFault = (errorCode: string, message: string, outcomeKnown = true) =>
  ({ ok: false as const, errorCode, message, outcomeKnown });
const mekaReadFailure = (message: string) => mekaSubmitFault('FACTS_UNAVAILABLE', message);

function mekaReadPayload(raw: unknown, route?: string): MekaRecord | undefined {
  const top = mekaRecord(raw);
  if (!top || top.ok === false || top.error) return;
  if (route && top.route !== undefined && top.route !== route) return;
  return mekaRecord(top.output ?? top.result ?? top);
}

function mekaFailureMessage(raw: unknown, fallback: string): string {
  return mekaText(mekaRecord(mekaRecord(raw)?.error)?.message, 300) ??
    mekaText(mekaRecord(raw)?.message, 300) ?? fallback;
}

function mekaReadP4Facts(directory: string, raw: unknown): MekaP4Facts {
  const warnings: string[] = [];
  const base = { directory, warnings, files: [], changelists: {} };
  const payload = mekaReadPayload(raw);
  if (!payload) return { ...base, available: false, error: mekaFailureMessage(raw, '无法读取本地 P4 工作区') };
  const scoped = payload.mekaWorkspaceDirectory ?? payload.p4RootPath;
  const entries = Array.isArray(payload.openedFiles) ? payload.openedFiles
    : Array.isArray(payload.staged) && Array.isArray(payload.unstaged) ? [...payload.staged, ...payload.unstaged] : null;
  if (!entries || entries.length > mekaFileLimit || !mekaSameDirectory(directory, scoped) ||
      payload.truncated === true || payload.complete === false || payload.partial === true || payload.scanIncomplete ||
      payload.mekaCoverage === 'partial' || payload.mekaIncomplete === true || payload.kvUnavailable) {
    return { ...base, available: false, error: 'P4 改动清单未核对到当前工作区，或清单不完整' };
  }
  if (payload.mekaCoverage === 'opened-only') warnings.push('P4 清单只覆盖已打开的文件');
  const changelists: MekaP4Facts['changelists'] = {};
  for (const entry of mekaArray(payload.changelists)) {
    const row = mekaRecord(entry);
    const id = mekaNumber(row?.id);
    if (!id || !row) continue;
    const description = typeof row.description === 'string' ? row.description.slice(0, 4000) : '';
    const jiraKeys = [...new Set(description.toUpperCase().match(/\b[A-Z][A-Z0-9_]*-\d+\b/g) ?? [])];
    const verified = typeof row.description === 'string' && !row.descriptionError && row.descriptionTruncated !== true;
    const previous = changelists[id];
    changelists[id] = previous
      ? { description: previous.description, jiraKeys: [...new Set([...previous.jiraKeys, ...jiraKeys])], verified: false }
      : { description, jiraKeys, verified, ...(row.fileCountExact === true ? { exactFileCount: mekaNumber(row.fileCount) } : {}) };
  }
  if (payload.mekaChangelistsUnavailable === true) warnings.push('部分 P4 CL 的 Jira 归属暂不可核对');
  const files = new Map<string, MekaP4Facts['files'][number]>();
  for (const entry of entries) {
    const row = mekaRecord(entry);
    const absolute = mekaText(row?.path);
    const relativePath = mekaP4Relative(directory, absolute);
    const change = row?.change;
    const changelist = change == null || change === '' || change === 'unassigned' ? 'unassigned'
      : change === 'default' ? 'default' : mekaNumber(change);
    if (!absolute || !relativePath || /\.\.\.|[*@#%]/.test(relativePath) || !changelist) {
      return { ...base, available: false, error: 'P4 清单含越界路径、无效文件或无法识别的 CL' };
    }
    const key = /^[a-z]:/i.test(directory) ? relativePath.toLowerCase() : relativePath;
    const previous = files.get(key);
    if (previous && previous.changelist !== changelist) {
      return { ...base, available: false, error: 'P4 同一文件的 CL 归属冲突' };
    }
    files.set(key, { path: absolute, relativePath, changelist, action: mekaText(row?.action, 64) });
  }
  return { ...base, available: true, files: [...files.values()], changelists };
}

function mekaGitRegistry(status: MekaRecord | undefined, root: MekaRecord | undefined) {
  const registered = new Map<string, boolean>();
  const catalogue = mekaRecord(root?.mekaSubmoduleCatalogue);
  const add = (items: unknown[], allowInitialized: boolean) => {
    for (const value of items) {
      const entry = mekaRecord(value);
      const scope = mekaGitPath(entry?.path);
      if (scope) registered.set(scope, registered.get(scope) === true || (allowInitialized && entry?.initialized === true));
    }
  };
  add(mekaArray(status?.submodules), true);
  if (catalogue?.gitlinksVerified === true) add(mekaArray(catalogue.entries), true);
  add(mekaArray(root?.submodules), false);
  return registered;
}

function mekaGitRepository(raw: unknown, submodulePath?: string): MekaGitRepoFacts {
  const base = { submodulePath, warnings: [], files: [] };
  const payload = mekaReadPayload(raw, 'git.preview');
  if (!payload) return { ...base, available: false, error: mekaFailureMessage(raw, '无法读取 Git 改动') };
  if (payload.mekaExactScope !== (submodulePath ?? '.') || !Array.isArray(payload.changes) ||
      payload.mekaTotal !== payload.changes.length || payload.changes.length > mekaFileLimit ||
      payload.truncated === true || payload.complete === false || payload.partial === true) {
    return { ...base, available: false, error: 'Git 改动清单范围不匹配或未完整返回' };
  }
  const files = new Map<string, MekaInventoryFile>();
  for (const value of payload.changes) {
    const row = mekaRecord(value);
    const name = mekaGitPath(row?.path);
    const original = row?.originalPath ?? row?.previousPath;
    const previousPath = mekaGitPath(original);
    if (!name || (original != null && !previousPath)) {
      return { ...base, available: false, error: 'Git 清单含越界路径或无效重命名路径' };
    }
    if (row?.kind === 'conflicted' || String(row?.indexStatus) === 'U' || String(row?.worktreeStatus) === 'U') {
      return { ...base, available: false, error: 'Git 仓库有未解决的冲突' };
    }
    files.set(name, { path: name, relativePath: name, previousPath, action: mekaText(row?.kind, 64),
      ...(mekaRecord(row?.submodule) ? { gitlink: true } : {}),
      ...(typeof row?.indexStatus === 'string' && ![' ', '?', '!'].includes(row.indexStatus) ? { staged: true } : {}) });
  }
  return { ...base, available: true, files: [...files.values()] };
}

function mekaReadGitFacts(
  projectId: string, instance: MekaSubmitWorkspace['instances'][number], raw?: MekaGitSubmitRead, error?: string,
): MekaGitFacts {
  const status = mekaReadPayload(raw?.status, 'git.submit.status');
  const root = mekaReadPayload(raw?.root, 'git.preview');
  const registered = mekaGitRegistry(status, root);
  const warnings: string[] = [];
  const repositories = [mekaGitRepository(raw?.root)];
  const reported = new Map(raw?.submodules.map(repo => [repo.path, repo.reply]));
  for (const [scope, initialized] of registered) {
    if (initialized && reported.has(scope)) {
      const payload = mekaReadPayload(reported.get(scope), 'git.preview');
      const parent = root?.commitSha;
      repositories.push(typeof parent === 'string' && /^[0-9a-f]{40}$/i.test(parent) && payload &&
          payload.mekaParentCommitSha !== parent
        ? { submodulePath: scope, files: [], warnings: [], available: false, error: 'Git 子仓对应的主仓版本已变化' }
        : mekaGitRepository(reported.get(scope), scope));
    } else if (initialized) {
      repositories.push({ submodulePath: scope, files: [], warnings: [], available: false, error: '本次未能读取该 Git 子仓' });
    }
  }
  if (!status && raw) warnings.push('无法读取 Git 提交策略及上次提交');
  if (mekaRecord(root?.mekaSubmoduleCatalogue)?.truncated === true) warnings.push('Git 子仓注册清单未完整返回');
  const policy = mekaRecord(status?.policy);
  const current = mekaRecord(status?.current);
  const lastSubmit = mekaRecord(current?.lastSubmit ?? status?.lastSubmit);
  const capabilities = mekaRecord(status?.capabilities);
  const bool = (value: unknown) => typeof value === 'boolean' ? value : undefined;
  const busy = root?.workspaceBusy ?? status?.workspaceBusy;
  const turns = root?.activeTurnCount ?? status?.activeTurnCount;
  const available = repositories.some(repo => repo.available);
  return {
    projectId, instanceId: instance.id, directory: instance.workingDir,
    available, warnings, ...(!available ? { error: error ?? repositories[0].error } : {}),
    policy: {
      allowedTypes: Array.isArray(policy?.allowedTypes)
        ? policy.allowedTypes.filter((type): type is string => typeof type === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(type))
        : undefined,
      targetBranch: mekaText(policy?.targetBranch, 120),
    },
    current: { branch: mekaText(current?.branch, 120), ...(lastSubmit ? { lastSubmit: {
      branch: mekaText(lastSubmit.branch, 120), targetBranch: mekaText(lastSubmit.targetBranch, 120),
      commitSha: mekaText(lastSubmit.commitSha, 64), shortSha: mekaText(lastSubmit.shortSha, 40),
      mergeRequestUrl: mekaReceiptUrl(lastSubmit.mergeRequestUrl), submittedAt: mekaSubmitTimestamp(lastSubmit.submittedAt),
    } } : {}) },
    capabilities: capabilities ? {
      submoduleSubmit: bool(capabilities.submoduleSubmit), refreshSubmodules: bool(capabilities.refreshSubmodules),
      dryRun: bool(capabilities.dryRun),
    } : undefined,
    workspaceBusy: bool(busy),
    activeTurnCount: typeof turns === 'number' && Number.isSafeInteger(turns) && turns >= 0 ? turns : undefined,
    registeredSubmodules: [...registered.keys()].sort(mekaCompare),
    repositories,
  };
}

export async function collectMekaSubmitWorkspaceFacts(
  ports: MekaSubmitWorkspacePorts, sessionId: string, options: { isCurrent?: () => boolean } = {},
): Promise<MekaSubmitWorkspaceFacts> {
  const current = options.isCurrent ?? (() => true);
  const empty = (error: string): MekaSubmitWorkspaceFacts => ({ workspace: null, git: [], error });
  if (!current()) return empty('提交会话已变化');
  const workspace = await ports.resolveSessionWorkspace(sessionId).catch(() => null);
  if (!workspace || !current()) return empty('当前提交会话的工作区不可用');
  const p4 = workspace.directory
    ? ports.readP4Status(sessionId, workspace.directory).catch(() => mekaReadFailure('无法读取本地 P4 工作区'))
    : undefined;
  // Keep the server-side fan-out bounded; each instance has two parallel root reads.
  const git: MekaGitFacts[] = [];
  const projectId = workspace.projectId;
  const instances = [...new Map(workspace.instances.map(instance => [instance.id, instance])).values()];
  if (projectId) {
    for (let offset = 0; offset < instances.length && current(); offset += 2) {
      git.push(...await Promise.all(instances.slice(offset, offset + 2).map(async instance => {
        if (!instance.available) return mekaReadGitFacts(projectId, instance, undefined, '远端工作区当前不可用');
        const read = await ports.readGitSubmitFacts(projectId, instance.id).catch(() => undefined);
        return mekaReadGitFacts(projectId, instance, read);
      })));
    }
  }
  const rawP4 = await p4;
  if (!current()) return empty('提交会话已变化');
  return { workspace, git, ...(workspace.gitError ? { error: workspace.gitError } : {}),
    ...(workspace.directory ? { p4: mekaReadP4Facts(workspace.directory, rawP4) } : {}) };
}

const mekaPathKey = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '');
const mekaStageRank = (target: MekaSubmitTarget) => target.kind === 'git' ? 2 : target.kind === 'git-submodule' ? 1 : 0;

export function buildMekaSubmitTargets(
  facts: MekaSubmitWorkspaceFacts, options: { jiraKey?: string; touchedFiles?: readonly string[]; hintText?: string } = {},
): MekaSubmitTarget[] {
  const jira = options.jiraKey?.trim().toUpperCase();
  const p4 = facts.p4;
  const numbered = new Map<MekaP4Changelist, MekaSubmitTarget & { kind: 'p4' }>();
  const dedicated = new Set<number>();
  if (p4?.available) {
    for (const { changelist, ...file } of p4.files) {
      let target = numbered.get(changelist);
      if (!target) {
        const cl = typeof changelist === 'number' ? p4.changelists[changelist] : undefined;
        const otherTickets = jira ? cl?.jiraKeys.filter(key => key !== jira) ?? [] : [];
        const reason = otherTickets.length ? 'CL 关联其他 Jira：' + otherTickets.join('、')
          : jira && typeof changelist === 'number' && !cl?.verified ? '无法核对编号 CL 的 Jira 归属' : undefined;
        if (!reason && jira && typeof changelist === 'number' && cl?.jiraKeys.includes(jira)) dedicated.add(changelist);
        target = {
          kind: 'p4', directory: p4.directory, changelist, id: 'p4:' + changelist,
          label: typeof changelist === 'number' ? 'P4 · CL ' + changelist : 'P4 · ' + changelist,
          description: cl?.description, files: [],
          ...(reason ? { skipped: true, skipReason: reason } : {}),
        };
        numbered.set(changelist, target);
      }
      target.files.push({ ...file, selected: false });
    }
  }
  const targets: MekaSubmitTarget[] = [...numbered.values()];
  for (const instance of facts.git) {
    for (const repo of instance.repositories) {
      if (!repo.available || !repo.files.length) continue;
      const submodulePath = repo.submodulePath;
      const skipReason = submodulePath && instance.capabilities?.submoduleSubmit !== true
        ? '远端未声明支持子仓提交' : undefined;
      targets.push({
        kind: submodulePath ? 'git-submodule' : 'git', projectId: instance.projectId, instanceId: instance.instanceId,
        id: 'git:' + instance.instanceId + ':' + (submodulePath ?? '.'),
        label: submodulePath ?? instance.instanceId, submodulePath, registeredSubmodules: instance.registeredSubmodules,
        files: repo.files.map(file => ({ ...file, selected: false })),
        ...(skipReason ? { skipped: true, skipReason } : {}),
      });
    }
  }

  const index = new Map<string, Set<MekaSubmitFile>>();
  const hintBasenames = new Map<string, Set<MekaSubmitFile>>();
  const windowsIndex = new Map<string, Set<MekaSubmitFile>>();
  const windowsHintBasenames = new Map<string, Set<MekaSubmitFile>>();
  const indexFile = (into: typeof index, key: string, file: MekaSubmitFile) => {
    const matching = into.get(key) ?? new Set();
    matching.add(file);
    into.set(key, matching);
  };
  const gitDirectories = new Map(facts.git.map(repo => [repo.instanceId, repo.directory]));
  for (const target of targets) {
    const directory = target.kind === 'p4' ? target.directory
      : gitDirectories.get(target.instanceId);
    const foldCase = target.kind === 'p4' && /^[a-z]:/i.test(target.directory);
    const pathIndex = foldCase ? windowsIndex : index;
    const basenameIndex = foldCase ? windowsHintBasenames : hintBasenames;
    const key = (value: string) => foldCase ? mekaPathKey(value).toLowerCase() : mekaPathKey(value);
    for (const file of target.files) {
      for (const relative of [file.relativePath, file.previousPath]) {
        if (!relative) continue;
        indexFile(pathIndex, key(relative), file);
        const fromRoot = target.kind === 'git-submodule' ? target.submodulePath + '/' + relative : relative;
        indexFile(pathIndex, key(fromRoot), file);
        if (directory) indexFile(pathIndex, key(directory.replace(/[\\/]$/, '') + '/' + fromRoot), file);
        const basename = relative.split('/').at(-1);
        if (basename?.includes('.')) indexFile(basenameIndex, key(basename), file);
      }
    }
  }
  const uniqueMatch = (key: string, basename = false) => {
    const folded = key.toLowerCase();
    const matches = new Set([
      ...index.get(key) ?? [], ...windowsIndex.get(folded) ?? [],
      ...(basename ? hintBasenames.get(key) ?? [] : []),
      ...(basename ? windowsHintBasenames.get(folded) ?? [] : []),
    ]);
    if (matches.size === 1) return [...matches][0];
  };
  const touched = new Set<MekaSubmitFile>();
  for (const input of options.touchedFiles ?? []) {
    const match = uniqueMatch(mekaPathKey(input));
    if (match) touched.add(match);
  }
  const hinted = new Set<MekaSubmitFile>();
  if (options.hintText) {
    // Require a whole file token or a quoted path. Directory names, substrings and
    // ambiguous repository-relative paths don't identify a file.
    const tokens = mekaPathKey(options.hintText).matchAll(/"([^"]+)"|'([^']+)'|`([^`]+)`|[^\s,;，。；()\[\]{}"'`]+/g);
    for (const token of tokens) {
      const key = (token[1] ?? token[2] ?? token[3] ?? token[0]).replace(/[。.,，:：]+$/, '');
      const normalized = mekaPathKey(key);
      const match = uniqueMatch(normalized, !normalized.includes('/'));
      if (match) hinted.add(match);
    }
  }
  for (const target of targets) {
    const isDedicated = target.kind === 'p4' && typeof target.changelist === 'number' && dedicated.has(target.changelist);
    const restrictLoose = dedicated.size > 0 && target.kind === 'p4' && typeof target.changelist !== 'number';
    for (const file of target.files) {
      if (touched.has(file)) file.touchedBySession = true;
      file.selected = !target.skipped && (isDedicated || touched.has(file) || (!restrictLoose && hinted.has(file)));
    }
    if (isDedicated) target.autoMatchedReason = 'CL 描述匹配 ' + jira + '，已预选全部文件';
    if (restrictLoose) {
      const excluded = target.files.filter(file => !file.selected).length;
      if (excluded) target.autoMatchedReason = '已排除 ' + excluded + ' 个未命中本次会话的文件';
    }
  }
  const rank = (target: MekaSubmitTarget) => {
    if (target.kind !== 'p4') return target.kind === 'git-submodule' ? 4 : 5;
    if (target.changelist === 'default') return 2;
    if (target.changelist === 'unassigned') return 3;
    return dedicated.has(target.changelist) ? 0 : 1;
  };
  const ordered = targets.sort((a, b) => Number(!!a.skipped) - Number(!!b.skipped) || rank(a) - rank(b) ||
    (a.kind === 'p4' && b.kind === 'p4' && typeof a.changelist === 'number' && typeof b.changelist === 'number'
      ? a.changelist - b.changelist : mekaCompare(a.id, b.id)));
  return detectMekaGitlinkWaitingTargets(ordered);
}

/** Recompute after every selection change. A registered gitlink blocks the whole parent repository. */
export function detectMekaGitlinkWaitingTargets(targets: readonly MekaSubmitTarget[]): MekaSubmitTarget[] {
  return targets.map(target => {
    if (target.kind !== 'git' || target.completed || target.skipped) return target;
    const registered = new Map(target.registeredSubmodules.map(scope => [mekaPathKey(scope), scope]));
    const blocked = [...new Set(target.files.filter(file => file.selected)
      .map(file => registered.get(mekaPathKey(file.path)) ?? (file.gitlink ? file.path : undefined))
      .filter((scope): scope is string => scope !== undefined))];
    if (blocked.length) {
      return { ...target, waiting: true, waitingOnSubmodules: blocked,
        waitingReason: '子仓 ' + blocked.join('、') + ' 真实合并前，主仓与引用一起等待' };
    }
    if (!target.waitingOnSubmodules) return target;
    const { waiting: _waiting, waitingReason: _reason, waitingOnSubmodules: _submodules, ...ready } = target;
    return ready;
  });
}

export function orderMekaExecutionBatch(targets: readonly MekaSubmitTarget[]): MekaSubmitTarget[] {
  return detectMekaGitlinkWaitingTargets(targets)
    .filter(target => !target.skipped && !target.waiting && !target.completed && target.files.some(file => file.selected))
    .sort((a, b) => mekaStageRank(a) - mekaStageRank(b) ||
      (a.kind === 'p4' && b.kind === 'p4' ? 0 : mekaCompare(a.id, b.id)));
}

const mekaBlockedHints: Readonly<Record<string, string>> = {
  'session-open': '先结束占用该远端实例的任务或归档 worker',
  'workspace-busy': '等当前仓库操作结束后再提交',
  'nothing-to-submit': '核对远端仓库是否还有改动',
  'branch-required': '先选择提交类型或正确的提交分支',
  'append-branch-required': '选择原 MR 的来源分支后再追加',
  'target-missing': '先在 MCPRouter 为项目设置目标分支',
  'submodule-commit-unpublished': '先提交并合并子仓改动',
  'submodule-not-initialized': '先初始化远端子仓',
  'submodule-dirty': '先处理子仓未提交或未推送的改动',
  'submodule-unregistered': '核对子仓的注册路径',
  'submodule-target-branch-missing': '核对子仓的目标分支',
  'submodule-host-not-allowed': '请维护者核对子仓远端主机的放行配置',
  'submodule-nested-unsupported': '将嵌套子仓拆开提交',
  'submodule-unsupported': '更新 MCPRouter 和远端运行时',
};

function mekaReceiptUrl(value: unknown): string | undefined {
  const text = mekaText(value, 2048);
  if (!text) return;
  try {
    const url = new URL(text);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return text;
  } catch {
    return;
  }
}

function mekaVerifiedMrUrl(value: unknown): string | undefined {
  const url = mekaReceiptUrl(value);
  return url && /\/merge_requests\/[1-9]\d*\/?$/.test(new URL(url).pathname) ? url : undefined;
}

function mekaIsManagedSubmitBranch(branch: unknown): branch is string {
  // Keep the branch shape and length aligned with MCPRouter's isSubmitBranch.
  return typeof branch === 'string' && branch.length <= 120 &&
    /^cindy-meka\/([a-z0-9][a-z0-9._-]{0,31})\/([a-z0-9][a-z0-9._-]{0,63})$/.test(branch) && isSafeBranchBaseRef(branch) &&
    branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

function mekaGitPushFacts(reply: MekaRecord): MekaGitPushFacts {
  const mr = mekaRecord(reply.mergeRequest);
  return {
    ...(reply.pushed === true ? { pushed: true as const } : {}),
    branch: mekaText(reply.branch, 120), commitSha: mekaText(reply.commitSha, 64), shortSha: mekaText(reply.shortSha, 40),
    mergeRequestUrl: mekaReceiptUrl(mr?.url ?? reply.mergeRequestUrl),
  };
}

export function normalizeMekaExecutorOutcome(
  target: Pick<MekaSubmitTarget, 'kind'>, rawReply: unknown,
  options?: { expectedMergeRequestUrl: string; expectedBranch: string },
): MekaExecutorOutcome {
  const unknown = (code: string, message: string, facts?: MekaGitPushFacts): MekaExecutorOutcome =>
    ({ status: 'unknown', code, message, retryable: false, ...facts });
  let reply = mekaRecord(rawReply);
  for (let depth = 0; reply && depth < 5; depth++) {
    const error = mekaRecord(reply.error);
    const code = (mekaText(error?.code ?? reply.errorCode ?? reply.code, 80) ?? 'EXECUTION_UNKNOWN').toUpperCase();
    const message = mekaFailureMessage(reply, '无法核实本次提交结果');
    const transportFailure = code !== 'EXECUTION_UNKNOWN' &&
      /TIME.?OUT|TIMED.?OUT|UNKNOWN|UNCONFIRMED|CANCELLED|ABORT|CONNECTION|NETWORK|FETCH_FAILED|ECONN|ETIMEDOUT|INCOMPLETE/.test(code);
    if (reply.outcomeKnown === false || error?.outcomeKnown === false || transportFailure ||
        /timed?\s*out|timeout|socket hang up|connection reset|network error|fetch failed|连接.{0,8}(?:中断|断开)|超时/i.test(message)) {
      return unknown(code, message, target.kind !== 'p4' && reply.pushed === true ? mekaGitPushFacts(reply) : undefined);
    }
    if (reply.status === 'blocked' || reply.ok === false || error || reply.status === 'failed') {
      if (target.kind !== 'p4' && reply.pushed === true) return unknown(code, message, mekaGitPushFacts(reply));
      const reason = mekaText(reply.reason, 160);
      const detail = mekaText(error?.reasonHint ?? reply.reasonHint, 300);
      const rejected = /^(?:INVALID_|BAD_|PERMISSION_DENIED$|FORBIDDEN$|AUTH_|NOT_AVAILABLE$|ROUTE_NOT_FOUND$|SCOPE_REQUIRED$|RATE_LIMITED$|RISK_CONFIRMATION_REQUIRED$|DECLINED$|NOTHING_TO_REVIEW$|P4_APPEND_FILES_REQUIRED$|APPROVED_SCOPE_CHANGED$)/.test(code);
      if (reply.status !== 'blocked' && !rejected && reply.outcomeKnown !== true && error?.outcomeKnown !== true) {
        return unknown(code, message);
      }
      return { status: 'failed', code: reply.status === 'blocked' ? 'EXECUTION_BLOCKED' : code,
        message: reason ?? message, reasonHint: detail ?? (reason && Object.hasOwn(mekaBlockedHints, reason) ? mekaBlockedHints[reason] : undefined) };
    }
    const nested = mekaRecord(reply.output ?? reply.result);
    if (!nested) break;
    reply = nested;
  }
  if (reply && target.kind === 'p4') {
    const reviewId = mekaNumber(reply.reviewId);
    const reviewUrl = mekaReceiptUrl(reply.reviewUrl);
    if (reviewId && reviewUrl) {
      const changeList = reply.changeList ?? reply.changelist;
      return { status: 'completed', provider: 'p4', reviewId, reviewUrl,
        changeList: mekaNumber(changeList) ?? (changeList === 'default' ? changeList : undefined) };
    }
  } else if (reply) {
    const facts = mekaGitPushFacts(reply);
    const mergeRequestUrl = mekaVerifiedMrUrl(facts.mergeRequestUrl);
    if (reply.status === 'submitted' && facts.pushed) {
      const mergeRequest = mekaRecord(reply.mergeRequest);
      const created = mergeRequest?.created;
      if (options !== undefined) {
        const expectedUrl = mekaVerifiedMrUrl(options?.expectedMergeRequestUrl);
        const expectedBranch = options?.expectedBranch;
        // Validate supplied URLs before projecting receipt facts. Malformed URLs
        // are dropped from facts and would otherwise look like an omitted URL.
        const reportedUrls = [mergeRequest?.url, reply.mergeRequestUrl].filter(url => url !== undefined);
        if (!expectedUrl || !mekaIsManagedSubmitBranch(expectedBranch) || facts.branch !== expectedBranch || created === true ||
            (reportedUrls.length === 0 && created !== false) || reportedUrls.some(url => {
              const verified = mekaVerifiedMrUrl(url);
              return !verified || !mekaSameMr(verified, expectedUrl);
            })) {
          return unknown('MR_APPEND_TARGET_MISMATCH', '远端返回的分支或 MR 与预期不一致，请核实已有写入', facts);
        }
        return { status: 'completed', provider: 'gitlab', mergeRequestUrl: mergeRequestUrl ?? expectedUrl,
          branch: facts.branch, shortSha: facts.shortSha };
      }
      if (mergeRequestUrl && created !== false) {
        return { status: 'completed', provider: 'gitlab', mergeRequestUrl, branch: facts.branch, shortSha: facts.shortSha };
      }
    }
    if (facts.pushed) return unknown('MR_UNVERIFIED', '分支已推送，尚未核实合并请求。请先在远端核实 MR。', facts);
  }
  return unknown('EXECUTION_INCOMPLETE', '执行器没有返回可核对的评审或合并请求回执，请核实后再操作');
}

export type MekaSubmitWrite =
  | { kind: 'p4'; sessionId: string; directory: string; executorInstanceId: string; args: MekaP4SubmitInput }
  | { kind: 'git'; projectId: string; input: MekaGitSubmitInput };

export interface MekaSubmitDesktopWorkspaceOptions {
  /** Main-owned one-shot approval for this exact write and its current owner/session. */
  consumeWriteAuthorization(write: MekaSubmitWrite): boolean;
  /** Resolves the authoritative PSB session → Router instance association in the current owner's scope. */
  resolveMekaPsbRouterInstance?(input: { sessionId: string; psbSessionId: string; projectId: string }): Promise<string | null>;
}

async function mekaOwnerScope() {
  const [{ getAuthState }, { isAppSessionBoundaryPending }] = await Promise.all([
    import('../authManager.js'), import('../appSessionState.js'),
  ]);
  const { dataOwnerId, ownerGeneration } = getAuthState();
  return () => {
    const current = getAuthState();
    return !isAppSessionBoundaryPending() && current.dataOwnerId === dataOwnerId && current.ownerGeneration === ownerGeneration;
  };
}

async function mekaSubmitSession(sessionId: string) {
  const [{ getDbClient }, { sessions }] = await Promise.all([
    import('../localDb/client/current.js'), import('../localDb/schema.js'),
  ]);
  const [row] = await getDbClient().drizzle.select({
    mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId,
    workspaceKind: sessions.workspaceKind, workingDir: sessions.workingDir,
    remoteHostId: sessions.remoteHostId, agentDeviceId: sessions.agentDeviceId,
  }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  return row;
}

async function mekaLocalSubmitDirectory(row: Awaited<ReturnType<typeof mekaSubmitSession>>): Promise<string | undefined> {
  const workingDir = row?.workingDir;
  if (row?.remoteHostId || row?.agentDeviceId || !workingDir || !path.isAbsolute(workingDir) ||
      !mekaAbsolutePath(workingDir, true) || /^\/(?:psb-remote|mcpr)(?:\/|$)/.test(workingDir)) return;
  if (!row.mekaProjectId && row.workspaceKind !== 'project') return;
  let registeredRoot = workingDir;
  if (row.mekaProjectId) {
    if (!row.mekaRoleId) return;
    const { getMekaProjectById } = await import('../localDb/ipc/mekaProjects.js');
    const project = await getMekaProjectById(row.mekaProjectId);
    if (!project?.path || project.configUnavailable || !path.isAbsolute(project.path) ||
        !mekaAbsolutePath(project.path, true)) return;
    registeredRoot = project.path;
  }
  const [root, directory] = await Promise.all([realpath(registeredRoot), realpath(workingDir)]);
  if (!mekaAbsolutePath(root, true) || !mekaAbsolutePath(directory, true) ||
      (!mekaSameDirectory(root, directory) && !mekaP4Relative(root, directory)) ||
      !(await stat(directory)).isDirectory()) return;
  return directory;
}

async function mekaP4Executor(directory: string, tool: 'p4_status' | 'p4_submit') {
  const [brain, { isGhostDisabledForWorkdir }] = await Promise.all([
    import('../cindy-brain/index.js'), import('../cindy-brain/ghostWorkdirPrefs.js'),
  ]);
  const ghost = brain.findGhostForInstanceId('meka-p4');
  const declaration = ghost?.manifest.tools?.find(entry => entry.name === tool);
  if (!ghost?.enabled || ghost.approval.state !== 'approved' || !declaration) return;
  const id = installedGhostStoragePart(ghost);
  if (isGhostDisabledForWorkdir(id, directory)) return;
  const revision = ghost.approval.revision;
  const isCurrent = () => {
    const latest = brain.findGhostForInstanceId(id);
    return !!latest?.enabled && installedGhostStoragePart(latest) === id && latest.approval.state === 'approved' &&
      latest.approval.revision === revision && !isGhostDisabledForWorkdir(id, directory);
  };
  return { id, dispatcher: brain.getGhostPipeDispatcher(), declaration, isCurrent };
}

function mekaP4ScopeMatches(raw: unknown, directory: string, changelist: MekaP4Changelist, selected: readonly string[]) {
  const fresh = mekaReadP4Facts(directory, raw);
  if (!fresh.available) return false;
  const owned = fresh.files.filter(file => file.changelist === changelist);
  const key = (file: string) => /^[a-z]:/i.test(directory) ? mekaPathKey(file).toLowerCase() : file;
  const keys = new Set(owned.map(file => key(file.path)));
  const approved = new Set(selected.map(key));
  return approved.size === selected.length && [...approved].every(file => keys.has(file)) &&
    (typeof changelist !== 'number' || (keys.size === selected.length &&
      fresh.changelists[changelist]?.exactFileCount === selected.length));
}

async function mekaRealP4File(directory: string, file: string): Promise<boolean> {
  const relative = mekaP4Relative(directory, file);
  if (!relative || /\.\.\.|[*@#%]/.test(relative)) return false;
  // Deleted files may not resolve themselves. Verify their nearest existing
  // parent and reject a dangling symlink rather than following a guessed path.
  let candidate = file;
  for (;;) {
    try {
      const type = await lstat(candidate);
      if (candidate === file && type.isDirectory()) return false;
      const resolved = await realpath(candidate);
      if (candidate === file && resolved !== candidate && (await stat(resolved)).isDirectory()) return false;
      return mekaSameDirectory(directory, resolved) ? candidate !== file : !!mekaP4Relative(directory, resolved);
    } catch (error) {
      if (mekaRecord(error)?.code !== 'ENOENT') return false;
      try {
        await lstat(candidate);
        return false;
      } catch (missing) {
        if (mekaRecord(missing)?.code !== 'ENOENT') return false;
      }
      const parent = path.dirname(candidate);
      if (parent === candidate || (!mekaSameDirectory(directory, parent) && !mekaP4Relative(directory, parent))) return false;
      candidate = parent;
    }
  }
}

async function mekaRouterService() {
  return (await import('../meka-settings/ipc.js')).getMekaRouterService();
}

const mekaInstanceId = (id: string) => /^[a-z0-9._-]{1,128}$/i.test(id);
const mekaMessage = (value: string) =>
  typeof value === 'string' && value.length <= 4096 && !!value.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const mekaSameMr = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

function mekaGitWriteScopeProblem(raw: unknown, submodulePath: string | undefined, paths: readonly string[]): string | undefined {
  const repo = mekaGitRepository(raw, submodulePath);
  if (!repo.available) return repo.error ?? '无法核对已批准的 Git 文件';
  const selected = new Set(paths);
  const registered = mekaGitRegistry(undefined, mekaReadPayload(raw, 'git.preview'));
  const available = new Set<string>();
  for (const file of repo.files) {
    available.add(file.path);
    if (file.previousPath) available.add(file.previousPath);
    const selectsPath = selected.has(file.path);
    if (file.previousPath && selectsPath !== selected.has(file.previousPath)) {
      return 'Git 重命名需要同时批准原路径和新路径';
    }
    if (file.staged && !selectsPath) return 'Git 暂存区包含本次未批准的文件，请先核对暂存区';
    if (!submodulePath && selectsPath && (file.gitlink || registered.has(file.path))) {
      return '子仓真实合并前，主仓与引用一起等待';
    }
  }
  if (paths.some(file => !available.has(file))) return 'Git 文件范围已变化，请重新读取和确认';
}

export function createMekaSubmitDesktopWorkspacePorts(options: MekaSubmitDesktopWorkspaceOptions): MekaSubmitWorkspacePorts {
  async function readMekaP4Status(sessionId: string, directory: string, includeMetadata: boolean): Promise<unknown> {
    const current = await mekaOwnerScope();
    if (!current() || !mekaSameDirectory(directory, await mekaLocalSubmitDirectory(await mekaSubmitSession(sessionId)))) {
      return mekaReadFailure('本地工作区已变化');
    }
    const executor = await mekaP4Executor(directory, 'p4_status');
    const property = mekaRecord(mekaRecord(executor?.declaration.parameters?.properties)?.mekaWorkspaceDirectory);
    if (!current() || !executor || property?.type !== 'string') return mekaReadFailure('当前 P4 插件未启用工作区状态读取');
    const call = (args: MekaRecord) => executor.dispatcher.callGhostTool({
      ghostId: executor.id, sessionId, tool: 'p4_status', args, timeoutMs: 15_000,
      isCurrent: () => current() && executor.isCurrent(),
    });
    const reply = await call({ mekaWorkspaceDirectory: directory });
    const payload = mekaReadPayload(reply);
    if (!current()) return mekaReadFailure('提交会话已变化');
    const scopedFiles = Array.isArray(payload?.openedFiles) ? payload.openedFiles
      : [...mekaArray(payload?.staged), ...mekaArray(payload?.unstaged)];
    if (!includeMetadata || !payload || Array.isArray(payload.changelists) ||
        !scopedFiles.some(file => mekaNumber(mekaRecord(file)?.change) !== undefined)) return reply;
    // The second reply supplies exact numbered CL counts and descriptions only.
    const metadata = mekaReadPayload(await call({}).catch(() => undefined));
    if (!current()) return mekaReadFailure('提交会话已变化');
    const metadataRoot = mekaText(metadata?.p4RootPath);
    if (!metadataRoot || (!mekaP4Relative(metadataRoot, directory) && !mekaSameDirectory(directory, metadataRoot)) ||
        !Array.isArray(metadata?.changelists)) {
      return { ...payload, mekaChangelistsUnavailable: true };
    }
    return { ...payload, changelists: metadata.changelists };
  }

  const ports: MekaSubmitWorkspacePorts = {
    async resolveSessionWorkspace(sessionId) {
      const current = await mekaOwnerScope();
      if (!current()) return null;
      const row = await mekaSubmitSession(sessionId);
      if (!row || !current()) return null;
      const directory = mekaLocalSubmitDirectory(row).catch(() => undefined);
      const psbSessionId = parsePsbRemoteHostId(row.remoteHostId);
      const mcprInstanceId = parseMcprRemoteHostId(row.remoteHostId);
      const projectId = row.mekaRoleId && (!row.remoteHostId || mcprInstanceId || psbSessionId) && !row.agentDeviceId
        ? row.mekaProjectId ?? undefined : undefined;
      if (!projectId) {
        const local = await directory;
        return current() && local ? { directory: local, instances: [] } : null;
      }
      const remoteInstanceId = psbSessionId
        ? await options.resolveMekaPsbRouterInstance?.({ sessionId, psbSessionId, projectId }).catch(() => null)
        : mcprInstanceId;
      if (!current()) return null;
      if (psbSessionId && (!remoteInstanceId || !mekaInstanceId(remoteInstanceId))) {
        return { projectId, instances: [], gitError: '当前 PSB 会话缺少已核实的 Router 实例绑定' };
      }
      const router = await mekaRouterService();
      let mekaReadProjectBindings = router.listProjectBindings;
      if (psbSessionId && remoteInstanceId) {
        const mekaProjectBindings = await router.listProjectBindings(projectId).catch(() => null);
        if (!current()) return null;
        if (!mekaProjectBindings) {
          return { projectId, instances: [], gitError: '无法读取此 Meka 项目的 Router 实例绑定' };
        }
        if (!mekaProjectBindings.length) {
          return { projectId, instances: [], gitError: '此 Meka 项目尚未绑定 Router 实例' };
        }
        if (!mekaProjectBindings.includes(remoteInstanceId)) {
          return { projectId, instances: [], gitError: '当前 PSB 会话对应的 Router 实例未绑定到此 Meka 项目' };
        }
        mekaReadProjectBindings = async () => [remoteInstanceId];
      }
      const [local, binding] = await Promise.all([
        directory,
        readMekaWorkspaceBindings({
          getProjectBindings: mekaReadProjectBindings, get: router.getConnectionStatus, listInstances: router.listInstances,
        }, projectId, current).catch(() => ({ status: 'unavailable' as const })),
      ]);
      if (!current()) return null;
      if (binding.status !== 'bound') {
        return { directory: local, projectId, instances: [],
          ...(binding.status === 'unavailable' ? { gitError: '无法读取项目绑定的远端实例' } : {}) };
      }
      const instances = [...binding.ids].filter(id => mekaInstanceId(id) && (!remoteInstanceId || id === remoteInstanceId))
        .map(id => binding.instances.find(instance => instance.id === id) ?? { id, instanceId: id, workingDir: '', available: false });
      return { directory: local, projectId, instances,
        ...(remoteInstanceId && !instances.length ? { gitError: '当前远端实例未绑定到此 Meka 项目' } : {}) };
    },

    readP4Status: (sessionId, directory) => readMekaP4Status(sessionId, directory, true),

    async executeP4Submit(sessionId, args) {
      const current = await mekaOwnerScope();
      const denied = () => mekaSubmitFault('PERMISSION_DENIED', 'P4 提交所需的宿主批准或本地工作区已失效');
      if (!current()) return denied();
      const directory = await mekaLocalSubmitDirectory(await mekaSubmitSession(sessionId)).catch(() => undefined);
      const { mode, message, changelist, expectedReviewId } = args;
      const files = Array.isArray(args.files) ? [...args.files] : [];
      const reviewers = Array.isArray(args.reviewers) ? [...args.reviewers] : undefined;
      if (!directory || mode !== 'review' || !mekaMessage(message) || !files.length || files.length > 128 ||
          new Set(files).size !== files.length || (changelist !== undefined && changelist !== 'default' &&
            changelist !== 'unassigned' && !mekaNumber(changelist)) ||
          (expectedReviewId !== undefined && !mekaNumber(expectedReviewId)) ||
          (args.reviewers !== undefined && (!reviewers || reviewers.length > 30 || reviewers.some(name => !mekaText(name, 160))))) {
        return mekaSubmitFault('INVALID_INPUT', 'P4 提交参数或工作区无效');
      }
      const safeFiles = await Promise.all(files.map(file => mekaRealP4File(directory, file)));
      if (safeFiles.includes(false)) return mekaSubmitFault('INVALID_INPUT', 'P4 提交文件超出已批准的本地工作区');
      const executor = await mekaP4Executor(directory, 'p4_submit');
      const properties = mekaRecord(executor?.declaration.parameters?.properties);
      if (!executor || !current() || !mekaArray(mekaRecord(properties?.mode)?.enum).includes('review') ||
          mekaRecord(properties?.files)?.type !== 'array' ||
          (expectedReviewId !== undefined && mekaRecord(properties?.expectedReviewId)?.type !== 'number')) return denied();
      const scope = changelist ?? 'unassigned';
      const numbered = typeof scope === 'number';
      const fresh = await readMekaP4Status(sessionId, directory, numbered).catch(() => undefined);
      if (!current() || !mekaP4ScopeMatches(fresh, directory, scope, files)) {
        return mekaSubmitFault('APPROVED_SCOPE_CHANGED', numbered
          ? 'P4 编号 CL 的成员已变化或无法全量核实，请重新确认文件'
          : '选中的 P4 文件已离开原归属或无法核实，请刷新工作区后重新确认');
      }
      const approvedArgs: MekaP4SubmitInput = { mode, files, message,
        ...(changelist !== undefined ? { changelist } : {}), ...(expectedReviewId !== undefined ? { expectedReviewId } : {}),
        ...(reviewers !== undefined ? { reviewers } : {}) };
      const isCurrent = () => current() && executor.isCurrent();
      if (!isCurrent() || !options.consumeWriteAuthorization({
        kind: 'p4', sessionId, directory, executorInstanceId: executor.id, args: approvedArgs,
      })) return denied();
      const { changelist: _scope, ...wire } = approvedArgs;
      // Numbered CLs can consume all members. Carry the confirmed exact member
      // snapshot in a dedicated wire field when meka-p4 supports checking it under its write lock.
      const reply = await executor.dispatcher.callGhostTool({
        ghostId: executor.id, sessionId, tool: 'p4_submit',
        args: { ...wire, ...(typeof changelist === 'number' ? { changelist } : {}) }, isCurrent,
      }).catch(() => mekaSubmitFault('P4_EXECUTION_UNKNOWN', '未收到 P4 评审回执', false));
      if (!current() && normalizeMekaExecutorOutcome({ kind: 'p4' }, reply).status !== 'completed') {
        return mekaSubmitFault('P4_EXECUTION_UNKNOWN', '提交会话已变化，需核实 P4 结果', false);
      }
      return reply;
    },

    async readGitSubmitFacts(projectId, instanceId) {
      const current = await mekaOwnerScope();
      const router = await mekaRouterService();
      const read = async (route: string, input: MekaRecord) => {
        if (!current() || !mekaInstanceId(instanceId)) return mekaReadFailure('提交会话或远端实例已失效');
        return router.callProjectCapability(projectId, route, { instanceId, ...input })
          .catch(() => mekaReadFailure('无法读取远端 Git 工作区'));
      };
      const preview = (submodulePath?: string) => read('git.preview', {
        refresh: false, requireExactScope: true, ...(submodulePath ? { submodulePath } : {}),
      });
      const [status, root] = await Promise.all([read('git.submit.status', {}), preview()]);
      const rootPayload = mekaReadPayload(root, 'git.preview');
      const registered = mekaGitRegistry(mekaReadPayload(status, 'git.submit.status'), rootPayload);
      const scopes = [...registered].filter(([, initialized]) => initialized).map(([scope]) => scope)
        .sort(mekaCompare).slice(0, mekaSubmoduleReadLimit);
      const submodules: MekaGitSubmitRead['submodules'][number][] = [];
      if (rootPayload?.mekaExactScope === '.') {
        for (let offset = 0; offset < scopes.length && current(); offset += 2) {
          submodules.push(...await Promise.all(scopes.slice(offset, offset + 2)
            .map(async scope => ({ path: scope, reply: await preview(scope) }))));
        }
      }
      if (!current()) {
        const unavailable = mekaReadFailure('提交会话已变化');
        return { status: unavailable, root: unavailable, submodules: [] };
      }
      return { status, root, submodules };
    },

    async executeGitSubmit(projectId, input) {
      const current = await mekaOwnerScope();
      const { instanceId, submodulePath, type, branch, expectedMergeRequestUrl, message } = input;
      const paths = Array.isArray(input.paths) ? [...input.paths] : [];
      if (!mekaInstanceId(instanceId) || !mekaMessage(message) || paths.length === 0 || paths.length > 128 ||
          new Set(paths).size !== paths.length || paths.some(file => !mekaGitPath(file) || file.length > 1024) ||
          (submodulePath !== undefined && (!mekaGitPath(submodulePath) || submodulePath.length > 512)) ||
          (type !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(type)) ||
          (branch !== undefined && !mekaIsManagedSubmitBranch(branch)) ||
          (expectedMergeRequestUrl !== undefined && (!branch || !mekaVerifiedMrUrl(expectedMergeRequestUrl) ||
            !expectedMergeRequestUrl.startsWith('https://')))) {
        return mekaSubmitFault('INVALID_INPUT', 'Git 提交参数无效，追加 MR 需要原分支和有效的 HTTPS MR 地址');
      }
      const approvedInput: MekaGitSubmitInput = { instanceId, paths, message, ...(submodulePath ? { submodulePath } : {}),
        ...(type ? { type } : {}), ...(branch ? { branch } : {}), ...(expectedMergeRequestUrl ? { expectedMergeRequestUrl } : {}) };
      const router = await mekaRouterService();
      const bound = await router.listProjectBindings(projectId).catch((): string[] => []);
      const denied = () => mekaSubmitFault('PERMISSION_DENIED', 'Git 提交所需的宿主批准或项目绑定已失效');
      if (!current() || !bound.includes(instanceId)) return denied();
      const preview = await router.callProjectCapability(projectId, 'git.preview', {
        instanceId, refresh: false, requireExactScope: true, ...(submodulePath ? { submodulePath } : {}),
      }).catch(() => undefined);
      if (!current()) return denied();
      const problem = mekaGitWriteScopeProblem(preview, submodulePath, paths);
      if (problem) return mekaSubmitFault('APPROVED_SCOPE_CHANGED', problem);
      if (!options.consumeWriteAuthorization({ kind: 'git', projectId, input: approvedInput })) {
        return denied();
      }
      // The Router rejects this field on older builds. Never retry by dropping
      // the append expectation, as that could turn an append into a new MR.
      const reply = await router.callProjectCapability(projectId, 'git.submit', { ...approvedInput })
        .catch(() => mekaSubmitFault('GIT_EXECUTION_UNKNOWN', '未收到远端提交回执', false));
      const mekaScopeCurrent = current();
      const mekaAppend = expectedMergeRequestUrl && branch ? { expectedMergeRequestUrl, expectedBranch: branch } : undefined;
      if (mekaAppend || !mekaScopeCurrent) {
        const outcome = normalizeMekaExecutorOutcome({ kind: 'git' }, reply, mekaAppend);
        if (outcome.status === 'unknown' && outcome.code === 'MR_APPEND_TARGET_MISMATCH') {
          const { status: _status, code, message: mismatchMessage, retryable: _retryable, ...facts } = outcome;
          return { ...mekaSubmitFault(code, mismatchMessage, false), ...facts };
        }
        if (!mekaScopeCurrent && outcome.status !== 'completed' && (outcome.status !== 'unknown' || outcome.pushed !== true)) {
          return mekaSubmitFault('GIT_EXECUTION_UNKNOWN', '提交会话已变化，需核实 Git 结果', false);
        }
      }
      return reply;
    },
  };
  return ports;
}
