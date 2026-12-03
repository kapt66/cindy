const mekaExecutionActions = ['pull-all', 'reset-all', 'restore-file'] as const;
const mekaBatchActions = ['pull-all', 'reset-all'] as const;
const mekaBatchBlockReasons = ['unsupported', 'p4-opened-only', 'incomplete', 'scope-overlap', 'unavailable'] as const;
const mekaBatchGitEffects = ['add', 'modify', 'delete', 'discard-worktree'] as const;
const mekaBatchPlanStates = ['confirmable', 'blocked', 'unchanged'] as const;
export const MEKA_VCS_BATCH_CONFIRM_MS = 60_000;
const mekaExecutionStates = ['running', 'stopping', 'succeeded', 'partial', 'failed', 'cancelled', 'unknown'] as const;
const mekaExecutionRowStates = ['pending', 'checking', 'dispatched', 'awaiting-receipt',
  'succeeded', 'failed', 'cancelled', 'blocked', 'skipped', 'unknown'] as const;
const mekaExecutionReasons = ['unsupported', 'p4-opened-only', 'proof-stale', 'unavailable', 'scope-changed',
  'busy', 'duplicate-checkout', 'not-run', 'cancel-requested', 'operation-failed', 'outcome-unknown'] as const;
const mekaExecutionPhases = ['verify', 'fetch', 'apply', 'verify-result', 'stopping'] as const;
const mekaExecutionLogText = {
  'proof-verified': '已复核操作目标与确认依据。',
  'fetch-started': '执行端开始读取远端版本。',
  'apply-started': '执行端开始应用已确认的改动。',
  'verifying-result': '执行端正在核验实际结果。',
  'stop-request-observed': '执行端已收到停止请求，正在收尾。',
} as const;

export const MEKA_VCS_EXECUTION_LOG_LIMIT = 32;

export type MekaVcsExecutionAction = (typeof mekaExecutionActions)[number];
export type MekaVcsBatchExecutionAction = (typeof mekaBatchActions)[number];
type MekaVcsBatchIdentity = { readonly repositoryId: string };
export type MekaVcsBatchImpactRow = MekaVcsBatchIdentity & (
  | { readonly kind: 'git' | 'p4'; readonly state: 'blocked'; readonly reason: (typeof mekaBatchBlockReasons)[number] }
  | { readonly kind: 'git'; readonly state: 'ready' | 'unchanged';
      readonly version: { readonly kind: 'git'; readonly head: string; readonly targetOid: string };
      readonly files: readonly { readonly relativePath: string; readonly effect: (typeof mekaBatchGitEffects)[number] }[] }
  | { readonly kind: 'p4'; readonly state: 'ready';
      readonly version: { readonly kind: 'p4-sync'; readonly upperChange: string } | { readonly kind: 'p4-default-edit-revert' };
      readonly files: readonly { readonly relativePath: string; readonly effect: 'sync-file' | 'discard-default-edit';
        readonly haveRevision: string; readonly targetRevision: string }[] }
);
export interface MekaVcsBatchImpact {
  readonly state: (typeof mekaBatchPlanStates)[number];
  readonly rows: readonly MekaVcsBatchImpactRow[];
}
export interface MekaVcsBatchRepository {
  readonly id: string;
  readonly relPath: string;
  readonly kind: 'git' | 'p4';
  readonly available: boolean;
}
export interface MekaVcsExecutionTarget {
  readonly repositoryId: string;
  readonly relativePath: string;
}
export type MekaVcsExecutionIntent =
  | { readonly action: 'pull-all' | 'reset-all' }
  | { readonly action: 'restore-file'; readonly repositoryId: string; readonly proofId: string };

export type MekaVcsExecutionRequest = { readonly workspaceId: string; readonly repositoryId?: never } & (
  | { readonly action: 'prepareVcsExecution'; readonly intent: MekaVcsExecutionIntent }
  | { readonly action: 'submitVcsExecution'; readonly confirmationId: string }
  | { readonly action: 'readVcsExecution'; readonly executionId: string; readonly after?: number }
  | { readonly action: 'cancelVcsExecution'; readonly executionId: string }
);

export interface MekaVcsExecutionRow {
  readonly repositoryId: string;
  readonly kind: 'git' | 'p4';
  readonly state: (typeof mekaExecutionRowStates)[number];
  readonly reason?: (typeof mekaExecutionReasons)[number];
  readonly progress?: { readonly phase: (typeof mekaExecutionPhases)[number]; readonly percent?: number };
}

export interface MekaVcsExecutionLog {
  readonly sequence: number;
  readonly repositoryId: string;
  readonly code: keyof typeof mekaExecutionLogText;
}

export interface MekaVcsExecutionView {
  readonly workspaceId: string;
  readonly executionId: string;
  readonly action: MekaVcsExecutionAction;
  readonly state: (typeof mekaExecutionStates)[number];
  readonly rows: readonly MekaVcsExecutionRow[];
  readonly logLines: readonly MekaVcsExecutionLog[];
  readonly logsTruncated: boolean;
  readonly nextAfter: number;
}

export type MekaVcsExecutionResult =
  | { readonly kind: 'mekaVcsExecutionPlan'; readonly workspaceId: string; readonly action: MekaVcsExecutionAction;
      readonly confirmationId: string | null; readonly expiresAt: number | null; readonly rows: readonly MekaVcsExecutionRow[];
      readonly target?: MekaVcsExecutionTarget; readonly batchImpact?: MekaVcsBatchImpact }
  | (MekaVcsExecutionView & { readonly kind: 'mekaVcsExecutionAccepted' })
  | (MekaVcsExecutionView & { readonly kind: 'mekaVcsExecutionStatus'; readonly cancelRequested: boolean; readonly canCancel: boolean })
  | { readonly kind: 'mekaVcsExecutionCancelRequested'; readonly workspaceId: string; readonly executionId: string };

function mekaExecutionRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function mekaExecutionExact(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(row).every((key) => keys.includes(key));
}

function mekaExecutionEnum<T extends string>(choices: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && choices.some((choice) => choice === value);
}

function mekaExecutionId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

function mekaExecutionRepositoryId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\p{Cc}\uFFFD]/u.test(value);
}

export function readMekaVcsExecutionActions(value: unknown): readonly MekaVcsExecutionAction[] | null {
  if (!Array.isArray(value) || value.length > mekaExecutionActions.length ||
    !value.every((action) => mekaExecutionEnum(mekaExecutionActions, action)) ||
    new Set(value).size !== value.length) return null;
  return value;
}

export function readMekaVcsBatchExecutionActions(value: unknown): readonly MekaVcsBatchExecutionAction[] | null {
  if (!Array.isArray(value) || value.length > mekaBatchActions.length ||
    !value.every((action) => mekaExecutionEnum(mekaBatchActions, action)) ||
    new Set(value).size !== value.length) return null;
  return [...value];
}

function mekaBatchPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && value.normalize('NFC') === value &&
    value.split('/').every((part) => part.length > 0 && part.length <= 255 &&
      !/[\\:<>|?*"~\p{Cc}\p{Cf}\p{Cs}\uFFFD]/u.test(part) && !/[. ]$/u.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part) &&
      !/^(?:\.git(?:$|\.|attributes$|modules$|ignore$)|\.psb(?:$|-)|psb-share$)/iu.test(part));
}

function mekaBatchP4Path(value: string): boolean {
  return value.split('/').every((part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/u.test(part) && !part.includes('...'));
}

function mekaBatchVersion(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function mekaBatchRepo(repo: MekaVcsBatchRepository): boolean {
  if (!mekaExecutionRepositoryId(repo.id) || (repo.relPath !== '.' && !mekaBatchPath(repo.relPath))) return false;
  if (repo.kind === 'git') return repo.id === 'git:' + repo.relPath;
  const depot = /^p4:[A-Za-z0-9_.-]{1,128}:\/\/(.+)$/u.exec(repo.id)?.[1];
  return mekaBatchPath(depot) && depot.includes('/') && mekaBatchP4Path(depot);
}

function mekaBatchInventoryRoots(inventory: Iterable<MekaVcsBatchRepository>): ReadonlySet<string> | null {
  const roots = new Set<string>();
  const ids = new Set<string>();
  for (const repo of inventory) {
    const path = repo.relPath.toLowerCase();
    const id = repo.id.toLowerCase();
    if (!mekaBatchRepo(repo) || roots.has(path) || ids.has(id)) return null;
    roots.add(path);
    ids.add(id);
  }
  return roots.size > 0 && roots.size <= 64 ? roots : null;
}

export function isMekaVcsBatchInventory(repositories: readonly MekaVcsBatchRepository[]): boolean {
  return mekaBatchInventoryRoots(repositories) !== null;
}

function mekaBatchFilesDisjoint(paths: ReadonlySet<string>): boolean {
  return [...paths].every((path) => {
    const parts = path.split('/');
    return parts.slice(0, -1).every((_, index) => !paths.has(parts.slice(0, index + 1).join('/')));
  });
}

function readMekaBatchRow(
  value: unknown, repo: MekaVcsBatchRepository, action: MekaVcsBatchExecutionAction,
  roots: ReadonlySet<string>,
): MekaVcsBatchImpactRow | null {
  const row = mekaExecutionRecord(value);
  const { id: repositoryId, kind } = repo;
  if (!row || row.repositoryId !== repositoryId || row.kind !== kind) return null;
  if (row.state === 'blocked') {
    return mekaExecutionExact(row, ['repositoryId', 'kind', 'state', 'reason']) &&
      mekaExecutionEnum(mekaBatchBlockReasons, row.reason) ? { repositoryId, kind, state: 'blocked', reason: row.reason } : null;
  }
  const { state } = row;
  const version = mekaExecutionRecord(row.version);
  if (!version || (state !== 'ready' && state !== 'unchanged') ||
    !mekaExecutionExact(row, ['repositoryId', 'kind', 'state', 'version', 'files']) ||
    !Array.isArray(row.files) || row.files.length > (kind === 'git' ? 128 : 16)) return null;
  const seen = new Set<string>();
  const checked = [];
  for (const raw of row.files) {
    const file = mekaExecutionRecord(raw);
    if (!file || !mekaBatchPath(file.relativePath)) return null;
    const relative = file.relativePath.toLowerCase();
    if (seen.has(relative)) return null;
    seen.add(relative);
    const base = repo.relPath.toLowerCase();
    const path = base === '.' ? relative : base + '/' + relative;
    if ([...roots].some((child) => child !== base && (base === '.' || child.startsWith(base + '/')) &&
      (path === child || path.startsWith(child + '/') || child.startsWith(path + '/')))) return null;
    checked.push({ file, relativePath: file.relativePath });
  }
  if (!mekaBatchFilesDisjoint(seen)) return null;
  if (kind === 'git') {
    const { head, targetOid } = version;
    if (version.kind !== 'git' || !mekaExecutionExact(version, ['kind', 'head', 'targetOid']) ||
      !mekaBatchVersion(head, /^[a-f0-9]{40}$/u) || !mekaBatchVersion(targetOid, /^[a-f0-9]{40}$/u) ||
      (action === 'reset-all' ? targetOid !== head : targetOid === head && checked.length > 0) ||
      (state === 'unchanged') !== (head === targetOid && checked.length === 0)) return null;
    const files = [];
    for (const { file, relativePath } of checked) {
      const { effect } = file;
      if (!mekaExecutionExact(file, ['relativePath', 'effect']) || !mekaExecutionEnum(mekaBatchGitEffects, effect) ||
        (effect === 'discard-worktree') !== (action === 'reset-all')) return null;
      files.push({ relativePath, effect });
    }
    return { repositoryId, kind, state, version: { kind: 'git', head, targetOid }, files };
  }
  if (state !== 'ready' || checked.length === 0) return null;
  const revision = /^[1-9][0-9]{0,9}$/u;
  const pull = action === 'pull-all';
  const p4Version = pull
    ? version.kind === 'p4-sync' && mekaExecutionExact(version, ['kind', 'upperChange']) &&
      mekaBatchVersion(version.upperChange, revision) ? { kind: 'p4-sync' as const, upperChange: version.upperChange } : null
    : version.kind === 'p4-default-edit-revert' && mekaExecutionExact(version, ['kind'])
      ? { kind: 'p4-default-edit-revert' as const } : null;
  if (!p4Version) return null;
  const files = [];
  const effect = pull ? 'sync-file' : 'discard-default-edit';
  for (const { file, relativePath } of checked) {
    const { haveRevision, targetRevision } = file;
    if (!mekaExecutionExact(file, ['relativePath', 'effect', 'haveRevision', 'targetRevision']) ||
      !mekaBatchP4Path(relativePath) || file.effect !== effect ||
      !mekaBatchVersion(haveRevision, revision) || !mekaBatchVersion(targetRevision, revision) ||
      (pull ? Number(targetRevision) <= Number(haveRevision) : targetRevision !== haveRevision)) return null;
    files.push({ relativePath, effect, haveRevision, targetRevision } as const);
  }
  return { repositoryId, kind, state, version: p4Version, files };
}

export function parseMekaVcsBatchExecutionPlan(
  value: unknown, workspaceId: string, action: MekaVcsBatchExecutionAction,
  inventory: ReadonlyMap<string, MekaVcsBatchRepository>,
) {
  const body = mekaExecutionRecord(value);
  if (!body || body.workspaceId !== workspaceId || body.action !== action ||
    !mekaExecutionExact(body, ['workspaceId', 'action', 'state', 'confirmationToken', 'expiresAt', 'rows']) ||
    !mekaExecutionEnum(mekaBatchPlanStates, body.state) || !Array.isArray(body.rows) ||
    body.rows.length !== inventory.size || inventory.size === 0 || inventory.size > 64 ||
    new TextEncoder().encode(JSON.stringify(body.rows)).byteLength > 128 * 1024) return null;
  const roots = mekaBatchInventoryRoots(inventory.values());
  if (!roots) return null;
  const impact: MekaVcsBatchImpactRow[] = [];
  const seen = new Set<string>();
  for (const raw of body.rows) {
    const id = mekaExecutionRecord(raw)?.repositoryId;
    const repo = typeof id === 'string' ? inventory.get(id) : undefined;
    if (!repo || seen.has(repo.id)) return null;
    const row = readMekaBatchRow(raw, repo, action, roots);
    if (!row || (body.state === 'confirmable' && !repo.available)) return null;
    seen.add(repo.id);
    impact.push(row);
  }
  const state = impact.some((row) => row.state === 'blocked') ? 'blocked' :
    impact.some((row) => row.state === 'ready') ? 'confirmable' : 'unchanged';
  const { confirmationToken, expiresAt } = body;
  if (state !== body.state || (state === 'confirmable'
    ? typeof confirmationToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(confirmationToken) ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= 0
    : confirmationToken !== null || expiresAt !== null)) return null;
  const rows: MekaVcsExecutionRow[] = impact.map((row) => ({
    repositoryId: row.repositoryId, kind: row.kind,
    ...(state === 'confirmable' ? { state: 'pending' } : row.state === 'blocked'
      ? { state: 'blocked', reason: row.reason === 'incomplete' || row.reason === 'scope-overlap' ? 'unavailable' : row.reason }
      : { state: 'skipped', reason: 'not-run' }),
  }));
  const batchImpact: MekaVcsBatchImpact = { state, rows: impact };
  return { rows, batchImpact, confirmationToken: confirmationToken as string | null, expiresAt: expiresAt as number | null };
}

export function isMekaVcsManagedRestorePath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.trim() !== value ||
    /[\\:*?"<>|[\]#%@\p{Cc}\p{Cf}\uFFFD]/u.test(value)) return false;
  const segments = value.split('/');
  return segments.length <= 64 && segments.every((part) => part.length > 0 &&
    !/[. ]$/u.test(part) &&
    !['.git', '.psb', 'psb-share'].includes(part.normalize('NFC').toLowerCase()) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part));
}

function mekaExecutionCursor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 999_999_999_999_999;
}

export function isMekaVcsExecutionAction(action: unknown): action is MekaVcsExecutionRequest['action'] {
  return action === 'prepareVcsExecution' || action === 'submitVcsExecution' ||
    action === 'readVcsExecution' || action === 'cancelVcsExecution';
}

export function isMekaVcsExecutionRequest(input: { readonly action: unknown }): input is MekaVcsExecutionRequest {
  return isMekaVcsExecutionAction(input.action);
}

export function readMekaVcsExecutionRequest(body: Record<string, unknown>, workspaceId: string): MekaVcsExecutionRequest | null {
  const { action } = body;
  const keys = ['action', 'workspaceId'];
  if (action === 'prepareVcsExecution') {
    const intent = mekaExecutionRecord(body.intent);
    if (!mekaExecutionExact(body, [...keys, 'intent']) || !intent) return null;
    if ((intent.action === 'pull-all' || intent.action === 'reset-all') && mekaExecutionExact(intent, ['action'])) {
      return { workspaceId, action, intent: { action: intent.action } };
    }
    if (intent.action === 'restore-file' && mekaExecutionExact(intent, ['action', 'repositoryId', 'proofId']) &&
      mekaExecutionRepositoryId(intent.repositoryId) && intent.repositoryId.startsWith('git:') &&
      typeof intent.proofId === 'string' && /^[A-Za-z0-9_-]{16,128}$/u.test(intent.proofId)) {
      return { workspaceId, action, intent: { action: intent.action, repositoryId: intent.repositoryId, proofId: intent.proofId } };
    }
  } else if (action === 'submitVcsExecution') {
    if (mekaExecutionExact(body, [...keys, 'confirmationId']) && mekaExecutionId(body.confirmationId)) {
      return { workspaceId, action, confirmationId: body.confirmationId };
    }
  } else if (action === 'readVcsExecution' && mekaExecutionExact(body, [...keys, 'executionId', 'after']) &&
    mekaExecutionId(body.executionId) && (body.after === undefined || mekaExecutionCursor(body.after))) {
    return { workspaceId, action, executionId: body.executionId, ...(typeof body.after === 'number' ? { after: body.after } : {}) };
  } else if (action === 'cancelVcsExecution' && mekaExecutionExact(body, [...keys, 'executionId']) && mekaExecutionId(body.executionId)) {
    return { workspaceId, action, executionId: body.executionId };
  }
  return null;
}

function readMekaExecutionRows(value: unknown): MekaVcsExecutionRow[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) return null;
  const rows: MekaVcsExecutionRow[] = [];
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    const row = mekaExecutionRecord(item);
    if (!row || !mekaExecutionExact(row, ['repositoryId', 'kind', 'state', 'reason', 'progress']) ||
      !mekaExecutionRepositoryId(row.repositoryId) || seen.has(row.repositoryId) ||
      (row.kind !== 'git' && row.kind !== 'p4') || !mekaExecutionEnum(mekaExecutionRowStates, row.state)) return null;
    const { reason } = row;
    if (reason !== undefined && !mekaExecutionEnum(mekaExecutionReasons, reason)) return null;
    const progress = row.progress === undefined ? undefined : mekaExecutionRecord(row.progress);
    if (progress === null || (progress && (!mekaExecutionExact(progress, ['phase', 'percent']) ||
      !mekaExecutionEnum(mekaExecutionPhases, progress.phase) ||
      (progress.percent !== undefined && (typeof progress.percent !== 'number' || !Number.isFinite(progress.percent) ||
        progress.percent < 0 || progress.percent > 100))))) return null;
    rows.push({ repositoryId: row.repositoryId, kind: row.kind, state: row.state,
      ...(reason === undefined ? {} : { reason }),
      ...(progress ? { progress: { phase: progress.phase as (typeof mekaExecutionPhases)[number],
        ...(typeof progress.percent === 'number' ? { percent: progress.percent } : {}) } } : {}),
    });
    seen.add(row.repositoryId);
  }
  return rows;
}

export function parseMekaVcsExecutionPlan(value: unknown, workspaceId: string, action: MekaVcsExecutionAction) {
  const row = mekaExecutionRecord(value);
  if (!row || row.workspaceId !== workspaceId || row.action !== action ||
    !mekaExecutionExact(row, ['workspaceId', 'action', 'confirmationToken', 'expiresAt', 'rows',
      ...(action === 'restore-file' ? ['target'] : [])])) return null;
  const rows = readMekaExecutionRows(row.rows);
  if (!rows || rows.some((entry) => entry.progress !== undefined ||
    (entry.state === 'pending' ? entry.reason !== undefined :
      (entry.state !== 'blocked' && entry.state !== 'skipped') || entry.reason === undefined))) return null;
  const { confirmationToken, expiresAt } = row;
  const rawTarget = mekaExecutionRecord(row.target);
  const target = rawTarget && mekaExecutionExact(rawTarget, ['repositoryId', 'relativePath']) &&
    mekaExecutionRepositoryId(rawTarget.repositoryId) && isMekaVcsManagedRestorePath(rawTarget.relativePath)
    ? { repositoryId: rawTarget.repositoryId, relativePath: rawTarget.relativePath } : undefined;
  if (action === 'restore-file' &&
    (!target || rows.length !== 1 || rows[0]?.repositoryId !== target.repositoryId || rows[0]?.kind !== 'git')) return null;
  if (confirmationToken === null && expiresAt === null && rows.every((entry) => entry.state !== 'pending')) {
    return { rows, confirmationToken, expiresAt, target };
  }
  return typeof confirmationToken === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(confirmationToken) &&
    typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > 0 &&
    rows.some((entry) => entry.state === 'pending') ? { rows, confirmationToken, expiresAt, target } : null;
}

export function isMekaVcsExecutionTerminal(state: MekaVcsExecutionView['state']): boolean {
  return state === 'succeeded' || state === 'partial' || state === 'failed' || state === 'cancelled';
}

export function parseMekaVcsExecutionView(
  value: unknown, workspaceId: string, action: MekaVcsExecutionAction,
  planned: readonly MekaVcsExecutionRow[], after: number, executionId?: string,
): MekaVcsExecutionView | null {
  const row = mekaExecutionRecord(value);
  if (!row || row.workspaceId !== workspaceId || row.action !== action ||
    !mekaExecutionId(row.executionId) || (executionId !== undefined && row.executionId !== executionId) ||
    !mekaExecutionExact(row, ['workspaceId', 'action', 'executionId', 'state', 'rows', 'logLines', 'logsTruncated']) ||
    !mekaExecutionEnum(mekaExecutionStates, row.state) || typeof row.logsTruncated !== 'boolean' ||
    !Array.isArray(row.logLines) || row.logLines.length > MEKA_VCS_EXECUTION_LOG_LIMIT) return null;
  const rows = readMekaExecutionRows(row.rows);
  if (!rows || rows.length !== planned.length || rows.some((item, index) => {
    const original = planned[index];
    return !original || item.repositoryId !== original.repositoryId || item.kind !== original.kind ||
      (original.state !== 'pending' && (item.state !== original.state || item.reason !== original.reason || item.progress !== undefined));
  })) return null;
  const succeeded = rows.filter((item) => item.state === 'succeeded').length;
  if (isMekaVcsExecutionTerminal(row.state) &&
    (rows.some((item) => ['pending', 'checking', 'dispatched', 'awaiting-receipt', 'unknown'].includes(item.state)) ||
      (row.state === 'succeeded' && succeeded !== rows.length) ||
      (row.state === 'partial' && (succeeded === 0 || succeeded === rows.length)) ||
      ((row.state === 'cancelled' || row.state === 'failed') && succeeded !== 0))) return null;
  const logLines: MekaVcsExecutionLog[] = [];
  const logRepositories = new Set(planned.filter((item) => item.state === 'pending').map((item) => item.repositoryId));
  let nextAfter = after;
  for (const item of row.logLines as unknown[]) {
    const entry = mekaExecutionRecord(item);
    if (!entry || !mekaExecutionExact(entry, ['sequence', 'repositoryId', 'code', 'text']) ||
      !mekaExecutionCursor(entry.sequence) ||
      (logLines.length === 0 && row.logsTruncated ? entry.sequence <= after + 1 : entry.sequence !== nextAfter + 1) ||
      typeof entry.repositoryId !== 'string' || !logRepositories.has(entry.repositoryId) ||
      typeof entry.code !== 'string' || !Object.hasOwn(mekaExecutionLogText, entry.code)) return null;
    const code = entry.code as MekaVcsExecutionLog['code'];
    if (entry.text !== mekaExecutionLogText[code]) return null;
    logLines.push({ sequence: entry.sequence, repositoryId: entry.repositoryId, code });
    nextAfter = entry.sequence;
  }
  if (row.logsTruncated && logLines.length !== MEKA_VCS_EXECUTION_LOG_LIMIT) return null;
  return { workspaceId, executionId: row.executionId, action, state: row.state, rows,
    logLines, logsTruncated: row.logsTruncated, nextAfter };
}
