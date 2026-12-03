import path from 'node:path';
import type { MekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import type { MekaLocalP4Coverage, MekaLocalWorkspaceVcsResult } from '../../shared/meka-local-workspace-vcs.js';
import { mekaVcsRecord, type MekaVcsChange, type MekaVcsRepository, type MekaVcsRepositorySnapshot } from '../../shared/meka-workspace-vcs.js';

interface MekaLocalVcsTarget {
  readonly projectId: string;
  readonly directory: string;
}

interface MekaLocalVcsDeps {
  resolve(sessionId: string): Promise<MekaLocalVcsTarget | null>;
  readP4(sessionId: string, directory: string): Promise<unknown>;
  readBindings(projectId: string, current: () => boolean): Promise<MekaWorkspaceBindings>;
  readRouterRevision(projectId: string, instanceId?: string): Promise<string | null>;
  readGit(projectId: string, instanceId: string, submodulePath?: string): Promise<unknown>;
}

type MekaVcsReadRow = { repo: MekaVcsRepository; snapshot: MekaVcsRepositorySnapshot };

const mekaChangesLimit = 500;
const mekaSubmoduleReadLimit = 8;
const mekaSha = /^[0-9a-f]{40}$/i;
const mekaIsCommitSha = (value: unknown): value is string =>
  typeof value === 'string' && mekaSha.test(value) && !/^0+$/.test(value);
const mekaVcsText = (value: unknown, max = 4096): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max &&
  !/[\u0000-\u001f\u007f-\u009f]/u.test(value);

function mekaVcsRelative(value: unknown, maximum?: number): string | null {
  return mekaVcsText(value, maximum) && !value.includes('\\') &&
    value.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git(?:$|~)/i.test(part)) &&
    !/^[A-Za-z]:/.test(value) ? value : null;
}

function mekaMakeVcsReadRow(
  id: string, kind: 'p4' | 'git', label: string, relPath: string,
  changes?: MekaVcsChange[], total = changes?.length ?? 0, partial = false,
): MekaVcsReadRow {
  const list = changes?.slice(0, mekaChangesLimit) ?? [];
  return {
    repo: { id, kind, label, relPath, rootCheckout: relPath === '.', available: changes !== undefined },
    snapshot: { repositoryId: id, scannedAt: changes === undefined ? null : new Date().toISOString(),
      changes: list, total, truncated: partial || total > list.length },
  };
}

async function mekaReadP4(raw: Promise<unknown>, directory: string): Promise<MekaVcsReadRow & { coverage?: MekaLocalP4Coverage }> {
  const toRow = (changes?: MekaVcsChange[], partial = false) =>
    mekaMakeVcsReadRow('meka-local-p4', 'p4', path.basename(directory) || '.', '.', changes, changes?.length, partial);
  const payload = mekaVcsRecord(await raw.catch(() => null));
  if (!payload || !mekaVcsText(payload.mekaWorkspaceDirectory) || path.relative(directory, payload.mekaWorkspaceDirectory) !== '' ||
      !Array.isArray(payload.staged) || !Array.isArray(payload.unstaged)) return toRow();
  const files = new Map<string, MekaVcsChange>();
  let partial = payload.kvUnavailable === true || payload.mekaIncomplete === true || payload.mekaCoverage === 'partial';
  for (const file of [...payload.unstaged, ...payload.staged]) {
    const entry = mekaVcsRecord(file);
    const relative = mekaVcsText(entry?.path) && path.isAbsolute(entry.path)
      ? mekaVcsRelative(path.relative(directory, entry.path).split(path.sep).join('/')) : null;
    if (!relative || !mekaVcsText(entry?.action, 64)) {
      partial = true;
      continue;
    }
    const code = entry.action;
    const action = code.startsWith('move/') ? 'move' : code === 'add' || code === 'branch' ? 'add'
      : code === 'delete' ? 'delete' : 'edit';
    files.set(relative, { path: relative, action, code });
  }
  const coverage = payload.mekaCoverage === 'complete' || payload.mekaCoverage === 'partial'
    ? (partial || files.size > mekaChangesLimit ? 'partial' : 'complete') : 'opened-only';
  return { ...toRow([...files.values()], coverage !== 'complete'), coverage };
}

async function mekaReadGit(deps: MekaLocalVcsDeps, projectId: string, current: () => boolean): Promise<{
  rows: MekaVcsReadRow[]; catalogueLimited?: boolean; matches?: () => Promise<boolean>;
}> {
  const fallback = [mekaMakeVcsReadRow('meka-mcpr-git', 'git', 'MCPRouter', '.')];
  const revision = await deps.readRouterRevision(projectId).catch(() => null);
  if (!revision || !current()) return { rows: fallback };
  const binding = await deps.readBindings(projectId, current).catch(() => null);
  if (binding?.status !== 'bound' || binding.ids.size !== 1 || binding.instances.length !== 1 || !current()) return { rows: fallback };
  const [instance] = binding.instances;
  if (!instance?.available || !/^[A-Za-z0-9._-]{1,128}$/.test(instance.id)) return { rows: fallback };
  const { id } = instance;
  const matches = async () => current() && await deps.readRouterRevision(projectId, id).catch(() => null) === revision;
  if (!await matches() || !current()) return { rows: fallback };
  const label = mekaVcsText(instance.instanceId, 160) ? instance.instanceId : 'MCPRouter';
  const toRow = (scope: string, changes?: MekaVcsChange[], total?: number, partial = false) =>
    mekaMakeVcsReadRow(`meka-mcpr-git:${id}:${scope}`, 'git', scope === '.' ? label : scope, scope, changes, total, partial);
  const preview = async (scope: string, parentCommitSha?: string) => {
    const value = mekaVcsRecord(await deps.readGit(projectId, id, scope === '.' ? undefined : scope).catch(() => null));
    if (!value || value.mekaExactScope !== scope || mekaVcsRecord(value.instance)?.id !== id ||
        !mekaIsCommitSha(value.commitSha) || (parentCommitSha !== undefined && value.mekaParentCommitSha !== parentCommitSha) ||
        !Array.isArray(value.changes) || !Number.isSafeInteger(value.mekaTotal) ||
        typeof value.mekaTotal !== 'number' || value.mekaTotal < value.changes.length ||
        value.changes.length > 1000) return { row: toRow(scope), catalogue: null, commitSha: null };
    const changes: MekaVcsChange[] = [];
    for (const file of value.changes) {
      const row = mekaVcsRecord(file);
      const name = mekaVcsRelative(row?.path);
      if (!row || !name || typeof row.indexStatus !== 'string' || typeof row.worktreeStatus !== 'string') continue;
      const code = row.indexStatus + row.worktreeStatus;
      if (!/^[ MADRCUT?!]{2}$/.test(code)) continue;
      const action = row.kind === 'conflicted' || code.includes('U') || ['DD', 'AA'].includes(code) ? 'conflicted'
        : code === '??' ? 'untracked' : /[RC]/.test(code) ? 'move' : code.includes('D') ? 'deleted'
          : code.includes('A') ? 'add' : row.indexStatus !== ' ' ? 'staged' : 'modified';
      const previousPath = mekaVcsRelative(row.originalPath);
      changes.push({ path: name, action, code, ...(previousPath ? { previousPath } : {}) });
    }
    return {
      row: toRow(scope, changes, value.mekaTotal), catalogue: mekaVcsRecord(value.mekaSubmoduleCatalogue),
      commitSha: value.commitSha,
    };
  };
  const { row: root, catalogue, commitSha: parentCommitSha } = await preview('.');
  if (!await matches()) return { rows: fallback };
  const modules = catalogue?.entries;
  if (!parentCommitSha || catalogue?.gitlinksVerified !== true || typeof catalogue.truncated !== 'boolean' || !Array.isArray(modules)) {
    return { rows: fallback };
  }
  let catalogueLimited = catalogue.truncated || modules.length > 62;
  const paths = new Map<string, { initialized: boolean; indexCommitSha: string | null }>();
  for (const entry of modules.slice(0, 62)) {
    const module = mekaVcsRecord(entry);
    const scope = mekaVcsRelative(module?.path, 512);
    if (!scope || paths.has(scope) || typeof module?.initialized !== 'boolean' ||
        (module.indexCommitSha !== null && !mekaIsCommitSha(module.indexCommitSha))) {
      catalogueLimited = true;
      continue;
    }
    paths.set(scope, { initialized: module.initialized, indexCommitSha: module.indexCommitSha });
  }
  const initialized = [...paths].filter(([, module]) => module.initialized).map(([scope]) => scope);
  const active = new Set(initialized.slice(0, mekaSubmoduleReadLimit));
  catalogueLimited ||= active.size < paths.size;
  const rows = [...paths.keys()].map((scope) => toRow(scope));
  const order = [...paths.keys()];
  const heads = new Map<string, string>();
  for (let offset = 0; offset < order.length; offset += 2) {
    const batch = order.slice(offset, offset + 2);
    if (!batch.some((scope) => active.has(scope))) continue;
    if (!await matches()) return { rows: fallback };
    await Promise.all(batch.map(async (scope, position) => {
      if (!active.has(scope) || !current()) return;
      const result = await preview(scope, parentCommitSha);
      rows[offset + position] = result.row;
      if (result.commitSha) heads.set(scope, result.commitSha);
      else catalogueLimited = true;
    }));
  }
  const rootChanges = [...root.snapshot.changes];
  let total = root.snapshot.total;
  for (const [scope, head] of heads) {
    const index = paths.get(scope)?.indexCommitSha;
    if (!index || head === index) continue;
    const position = rootChanges.findIndex(change => change.path === scope && change.code !== '??');
    const change = rootChanges[position];
    if (change) {
      if (change.code?.[1] === ' ' && change.action !== 'conflicted') {
        rootChanges[position] = { ...change, action: 'mekaStagedModified', code: change.code[0] + 'M' };
      }
    } else if (!root.snapshot.truncated) {
      rootChanges.push({ path: scope, action: 'modified', code: ' M' });
      total++;
    }
  }
  return {
    rows: [toRow('.', rootChanges, total, catalogueLimited), ...rows], matches, catalogueLimited,
  };
}

export function createMekaLocalWorkspaceVcsReader(deps: MekaLocalVcsDeps) {
  return async (sessionId: string, current: () => boolean): Promise<MekaLocalWorkspaceVcsResult> => {
    try {
      const target = await deps.resolve(sessionId);
      if (!target || !current()) return { kind: 'unavailable' };
      const [p4, git] = await Promise.all([
        mekaReadP4(deps.readP4(sessionId, target.directory), target.directory),
        mekaReadGit(deps, target.projectId, current),
      ]);
      if (!current()) return { kind: 'unavailable' };
      const latest = await deps.resolve(sessionId);
      if (!current() || latest?.projectId !== target.projectId || latest.directory !== target.directory) return { kind: 'unavailable' };
      const gitCurrent = !git.matches || await git.matches();
      if (!current()) return { kind: 'unavailable' };
      const rows = [p4, ...(gitCurrent ? git.rows : [mekaMakeVcsReadRow('meka-mcpr-git', 'git', 'MCPRouter', '.')])];
      if (!rows.some(({ repo }) => repo.available)) return { kind: 'unavailable' };
      return { kind: 'snapshot', ...(p4.coverage ? { p4Coverage: p4.coverage } : {}),
        ...(gitCurrent && git.catalogueLimited ? { gitCatalogueLimited: true } : {}), snapshot: {
        repositories: rows.map(({ repo }) => repo), snapshots: rows.map(({ snapshot }) => snapshot),
        filesSupported: false, verifiedGitRevert: false,
      } };
    } catch {
      return { kind: 'readFailed' };
    }
  };
}
