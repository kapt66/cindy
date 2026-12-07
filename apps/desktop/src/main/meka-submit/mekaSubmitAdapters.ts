import type { MekaRouterInstance } from '../../shared/meka-router.js';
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

export type MekaRecord = Record<string, unknown>;
export type MekaP4Changelist = number | 'default' | 'unassigned';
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
export const mekaSubmoduleReadLimit = 8;
export const mekaRecord = (value: unknown): MekaRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as MekaRecord : undefined;
export const mekaText = (value: unknown, limit = 2000): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value : undefined;
export const mekaCompare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const mekaArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const mekaNumber = (value: unknown): number | undefined => {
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

export function mekaGitPath(value: unknown): string | undefined {
  const relative = mekaRelativePath(value);
  // The submit runtime normalizes whitespace and uses Git pathspecs. Only
  // values that remain one exact path through both layers enter an approval.
  return relative && relative === relative.trim() && !relative.startsWith(':') &&
    !/[*?\[\]]/.test(relative) ? relative : undefined;
}

export function mekaAbsolutePath(value: unknown, root = false): string | undefined {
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

export function mekaP4Relative(directory: string, candidate: unknown): string | undefined {
  const base = mekaAbsolutePath(directory, true);
  const file = mekaAbsolutePath(candidate);
  if (!base || !file) return;
  const prefix = base.endsWith('/') ? base : base + '/';
  const windows = /^[a-z]:/i.test(base);
  if (!(windows ? file.toLowerCase().startsWith(prefix.toLowerCase()) : file.startsWith(prefix))) return;
  return mekaRelativePath(file.slice(prefix.length));
}

export function mekaSameDirectory(left: string, right: unknown): boolean {
  const a = mekaAbsolutePath(left, true);
  const b = mekaAbsolutePath(right, true);
  return !!a && !!b && (/^[a-z]:/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
}

export const mekaSubmitFault = (errorCode: string, message: string, outcomeKnown = true) =>
  ({ ok: false as const, errorCode, message, outcomeKnown });
export const mekaReadFailure = (message: string) => mekaSubmitFault('FACTS_UNAVAILABLE', message);

export function mekaReadPayload(raw: unknown, route?: string): MekaRecord | undefined {
  const top = mekaRecord(raw);
  if (!top || top.ok === false || top.error) return;
  if (route && top.route !== undefined && top.route !== route) return;
  return mekaRecord(top.output ?? top.result ?? top);
}

function mekaFailureMessage(raw: unknown, fallback: string): string {
  return mekaText(mekaRecord(mekaRecord(raw)?.error)?.message, 300) ??
    mekaText(mekaRecord(raw)?.message, 300) ?? fallback;
}

export function mekaReadP4Facts(directory: string, raw: unknown): MekaP4Facts {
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

export function mekaGitRegistry(status: MekaRecord | undefined, root: MekaRecord | undefined) {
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

export function mekaGitRepository(raw: unknown, submodulePath?: string): MekaGitRepoFacts {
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

export const mekaPathKey = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '');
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

const mekaSameMr = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

export function mekaVerifiedMrUrl(value: unknown): string | undefined {
  const url = mekaReceiptUrl(value);
  return url && /\/merge_requests\/[1-9]\d*\/?$/.test(new URL(url).pathname) ? url : undefined;
}

export function mekaIsManagedSubmitBranch(branch: unknown): branch is string {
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
      const rejected = /^(?:INVALID_|BAD_|PERMISSION_DENIED$|FORBIDDEN$|AUTH_|NOT_AVAILABLE$|ROUTE_NOT_FOUND$|SCOPE_REQUIRED$|RATE_LIMITED$|RISK_CONFIRMATION_REQUIRED$|DECLINED$|NOTHING_TO_REVIEW$|P4_APPEND_FILES_REQUIRED$|APPROVED_SCOPE_CHANGED$|FACTS_UNAVAILABLE$)/.test(code);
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
