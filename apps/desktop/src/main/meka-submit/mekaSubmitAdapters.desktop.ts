import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { readMekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { findGhostForInstanceId, getGhostPipeDispatcher } from '../cindy-brain/index.js';
import { isGhostDisabledForWorkdir } from '../cindy-brain/ghostWorkdirPrefs.js';
import { getDbClient } from '../localDb/client/current.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { sessions } from '../localDb/schema.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import {
  mekaSubmoduleReadLimit, mekaRecord, mekaText, mekaCompare,
  mekaArray, mekaNumber, mekaGitPath, mekaAbsolutePath,
  mekaP4Relative, mekaSameDirectory, mekaSubmitFault, mekaReadFailure,
  mekaReadPayload, mekaReadP4Facts, mekaGitRegistry, mekaGitRepository,
  mekaPathKey, mekaVerifiedMrUrl, mekaIsManagedSubmitBranch, normalizeMekaExecutorOutcome,
  type MekaP4SubmitInput, type MekaGitSubmitInput, type MekaGitSubmitRead, type MekaSubmitWorkspacePorts,
  type MekaRecord, type MekaP4Changelist,
} from './mekaSubmitAdapters.js';

export type MekaSubmitWrite =
  | { kind: 'p4'; sessionId: string; directory: string; executorInstanceId: string; args: MekaP4SubmitInput }
  | { kind: 'git'; projectId: string; input: MekaGitSubmitInput };

export interface MekaSubmitDesktopWorkspaceOptions {
  /** Main-owned one-shot approval for this exact write and its current owner/session. */
  consumeWriteAuthorization(write: MekaSubmitWrite): boolean;
  /** Runs only the single approved P4 executor write call inside Main's executor confirmation scope. */
  runApprovedP4Dispatch?<T>(
    write: Extract<MekaSubmitWrite, { kind: 'p4' }>,
    dispatch: () => Promise<T>,
  ): Promise<T>;
  /** Resolves the authoritative PSB session → Router instance association in the current owner's scope. */
  resolveMekaPsbRouterInstance?(input: { sessionId: string; psbSessionId: string; projectId: string }): Promise<string | null>;
}

async function mekaOwnerScope() {
  const { dataOwnerId, ownerGeneration } = getAuthState();
  return () => {
    const current = getAuthState();
    return !isAppSessionBoundaryPending() && current.dataOwnerId === dataOwnerId && current.ownerGeneration === ownerGeneration;
  };
}

async function mekaSubmitSession(sessionId: string) {
  const [row] = await getDbClient().drizzle.select({
    mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId,
    workspaceKind: sessions.workspaceKind, workingDir: sessions.workingDir,
    remoteHostId: sessions.remoteHostId, agentDeviceId: sessions.agentDeviceId,
  }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  return row;
}

async function mekaLocalSubmitDirectory(row: Awaited<ReturnType<typeof mekaSubmitSession>>): Promise<string | undefined> {
  const workingDir = row?.workingDir;
  // agentDeviceId only moves Agent execution to another computer or shared provider;
  // the session, local workspace files, P4 checkout and MCPRouter bindings stay on this desktop.
  if (row?.remoteHostId || !workingDir || !path.isAbsolute(workingDir) ||
      !mekaAbsolutePath(workingDir, true) || /^\/(?:psb-remote|mcpr)(?:\/|$)/.test(workingDir)) return;
  if (!row.mekaProjectId && row.workspaceKind !== 'project') return;
  let registeredRoot = workingDir;
  if (row.mekaProjectId) {
    if (!row.mekaRoleId) return;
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
  const ghost = findGhostForInstanceId('meka-p4');
  const declaration = ghost?.manifest.tools?.find(entry => entry.name === tool);
  if (!ghost?.enabled || ghost.approval.state !== 'approved' || !declaration) return;
  const id = installedGhostStoragePart(ghost);
  if (isGhostDisabledForWorkdir(id, directory)) return;
  const revision = ghost.approval.revision;
  const isCurrent = () => {
    const latest = findGhostForInstanceId(id);
    return !!latest?.enabled && installedGhostStoragePart(latest) === id && latest.approval.state === 'approved' &&
      latest.approval.revision === revision && !isGhostDisabledForWorkdir(id, directory);
  };
  return { id, dispatcher: getGhostPipeDispatcher(), declaration, isCurrent };
}

function mekaP4WriteScopeProblem(
  raw: unknown, directory: string, changelist: MekaP4Changelist, selected: readonly string[],
): { code: string; message: string } | undefined {
  const fresh = mekaReadP4Facts(directory, raw);
  if (!fresh.available) {
    return { code: 'FACTS_UNAVAILABLE', message: fresh.error ?? '无法核实本地 P4 工作区状态，请刷新后重试' };
  }
  const owned = fresh.files.filter(file => file.changelist === changelist);
  const key = (file: string) => /^[a-z]:/i.test(directory) ? mekaPathKey(file).toLowerCase() : file;
  const keys = new Set(owned.map(file => key(file.path)));
  const approved = new Set(selected.map(key));
  if (typeof changelist === 'number') {
    const exactCount = fresh.changelists[changelist]?.exactFileCount;
    if (exactCount === undefined) {
      return { code: 'APPROVED_SCOPE_CHANGED', message: '无法全量核实 P4 编号 CL 的成员数量，请刷新工作区后重新确认' };
    }
    if (approved.size !== selected.length || keys.size !== selected.length ||
        exactCount !== selected.length || ![...approved].every(file => keys.has(file))) {
      return {
        code: 'APPROVED_SCOPE_CHANGED',
        message: exactCount !== selected.length
          ? `P4 编号 CL ${changelist} 当前含 ${exactCount} 个文件，与已确认的 ${selected.length} 个不一致，请刷新后重新确认`
          : `P4 编号 CL ${changelist} 的成员已变化，请刷新工作区后重新确认`,
      };
    }
    return;
  }
  if (approved.size !== selected.length || ![...approved].every(file => keys.has(file))) {
    return { code: 'APPROVED_SCOPE_CHANGED', message: '选中的 P4 文件已离开原归属或无法核实，请刷新工作区后重新确认' };
  }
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

const mekaInstanceId = (id: string) => /^[a-z0-9._-]{1,128}$/i.test(id);
const mekaMessage = (value: string) =>
  typeof value === 'string' && value.length <= 4096 && !!value.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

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
      const projectId = row.mekaRoleId && (!row.remoteHostId || mcprInstanceId || psbSessionId)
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
      const router = getMekaRouterService();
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
      if (!current()) return denied();
      const problem = mekaP4WriteScopeProblem(fresh, directory, scope, files);
      if (problem) return mekaSubmitFault(problem.code, problem.message);
      const approvedArgs: MekaP4SubmitInput = { mode, files, message,
        ...(changelist !== undefined ? { changelist } : {}), ...(expectedReviewId !== undefined ? { expectedReviewId } : {}),
        ...(reviewers !== undefined ? { reviewers } : {}) };
      const write: Extract<MekaSubmitWrite, { kind: 'p4' }> = {
        kind: 'p4', sessionId, directory, executorInstanceId: executor.id, args: approvedArgs,
      };
      const isCurrent = () => current() && executor.isCurrent();
      if (!isCurrent() || !options.consumeWriteAuthorization(write)) return denied();
      const { changelist: _scope, ...wire } = approvedArgs;
      // Numbered CLs can consume all members. Carry the confirmed exact member
      // snapshot in a dedicated wire field when meka-p4 supports checking it under its write lock.
      const dispatchP4 = () => executor.dispatcher.callGhostTool({
        ghostId: executor.id, sessionId, tool: 'p4_submit',
        args: { ...wire, ...(typeof changelist === 'number' ? { changelist } : {}) }, isCurrent,
      });
      const reply = await (options.runApprovedP4Dispatch
        ? options.runApprovedP4Dispatch(write, dispatchP4)
        : dispatchP4()).catch(() => mekaSubmitFault('P4_EXECUTION_UNKNOWN', '未收到 P4 评审回执', false));
      if (!current() && normalizeMekaExecutorOutcome({ kind: 'p4' }, reply).status !== 'completed') {
        return mekaSubmitFault('P4_EXECUTION_UNKNOWN', '提交会话已变化，需核实 P4 结果', false);
      }
      return reply;
    },

    async readGitSubmitFacts(projectId, instanceId) {
      const current = await mekaOwnerScope();
      const router = getMekaRouterService();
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
      const router = getMekaRouterService();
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
