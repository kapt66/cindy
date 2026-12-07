/**
 * Owner-database session metadata mapping, shared by the Desktop host and the
 * Node `cindy-host`. The client is injected; this module imports no Electron.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { EngineKind, SessionMeta, SessionStorage, WorkspaceKind } from '@cindy/maker-core';

import { dbToMakerEngineKind, makerToDbEngineKind, type DbEngineKind } from '../../shared/agentKindConversion.js';
import { canCombineAgentDeviceWithRemoteHost } from '../../shared/meka-router.js';
import { DESKTOP_VISIBLE_SESSION_SOURCES } from '../../shared/sessionSource.js';
import { normalizeWorkingDirForStorage } from '../../shared/workingDir.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { normalizeRemoteHostId } from '../localDb/mapper.js';
import { sessions } from '../localDb/schema.js';
import { resolveSessionIdentityForCreate } from './sessionIdentity.js';

// Task lifecycle path: plugin-engine rows ('acp') round-trip unchanged; built-in rows map as before.
function toDbKind(k: EngineKind): DbEngineKind {
  return makerToDbEngineKind(k);
}

function fromDbKind(k: string): EngineKind {
  return dbToMakerEngineKind(k);
}

function normalizeWorkspaceKind(value: unknown): WorkspaceKind {
  // WL-3.6：`'meka'` 是与 project／dialogue 同级的一级分类，必须在跨层写入路径上
  // 原样保留，不能收敛成 `'project'`（否则 DB 里出现「有 meka 身份、无 workspace_kind」
  // 的行，侧栏 Meka 段会整段丢失）。
  if (value === 'dialogue' || value === 'meka') return value;
  return 'project';
}

type NativeSessionOwner = NonNullable<Parameters<SessionStorage['update']>[2]>;

function nativeSessionOwnerMatches(owner: NativeSessionOwner | undefined) {
  if (!owner) return undefined;
  return and(eq(sessions.agentKind, toDbKind(owner.agentKind)),
    owner.agentKind === 'acp' ? eq(sessions.providerId, owner.providerId ?? '') : undefined,
    owner.sdkSessionId === undefined ? isNull(sessions.sdkSessionId) : eq(sessions.sdkSessionId, owner.sdkSessionId));
}

type SessionRow = typeof sessions.$inferSelect;

function rowToMeta(row: SessionRow): SessionMeta {
  return {
    id: row.id,
    agentKind: fromDbKind(row.agentKind),
    workDir: row.workingDir ?? '',
    title: row.title,
    model: row.model,
    providerId: row.providerId,
    workspaceKind: row.workspaceKind,
    projectDir: row.projectDir,
    effort: row.effort,
    permissionMode: row.permissionMode,
    fastMode: row.fastMode,
    planMode: row.planModeEnabled,
    ...(row.source === 'review' ? { reviewMode: true as const } : {}),
    sdkSessionId: row.sdkSessionId ?? undefined,
    parentSessionId: row.parentSessionId ?? undefined,
    remoteHostId: row.remoteHostId ?? undefined,
    ...(row.agentDeviceId ? { agentDeviceId: row.agentDeviceId } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Session metadata persistence over the owner database client.
 *
 * The client is injected so the Node `cindy-host` reuses this exact mapping
 * against its own connection instead of growing a second sessions adapter.
 */
export interface SessionStorageDeps {
  /** Current owner-bound client; the host swaps it at account boundaries. */
  db(): DbClient;
  /** Optional per-owner preference cleanup when a task row is hard-deleted. */
  pruneSessionContextBudget?(sessionId: string): void;
}

export class OwnerSessionStorage implements SessionStorage {
  constructor(private readonly deps: SessionStorageDeps) {}

  async create(meta: Omit<SessionMeta, 'createdAt' | 'updatedAt'>): Promise<SessionMeta> {
    const capturedClient = this.deps.db();
    const db = capturedClient.drizzle;
    const now = Date.now();
    const workingDir = normalizeWorkingDirForStorage(meta.workDir);
    const projectDir = normalizeWorkingDirForStorage(meta.projectDir);
    const workspaceKind = normalizeWorkspaceKind(meta.workspaceKind);
    const remoteHostId = normalizeRemoteHostId(meta.remoteHostId);
    const agentDeviceId = !remoteHostId || canCombineAgentDeviceWithRemoteHost(meta.agentKind, remoteHostId)
      ? normalizeRemoteHostId(meta.agentDeviceId)
      : null;
    // 创建侧身份唯一入口：工作区根落到已注册 Meka 项目路径时，新行写成
    // 「普通 workspaceKind + 成对绑定」，不再写 kind='meka'。这里也覆盖
    // scheduler / device-link / Orca 等由 maker storage 建行的路径；显式绑定由
    // 调用方先 provision 行（bootstrap 收口），storage 只负责路径推断。
    // 本适配器也被不装端口的 apps/host 复用，端口未安装时解析返回 null。
    // 规则见 docs/dev-rules/meka-assistant-session-binding.md §2。
    const identity = await resolveSessionIdentityForCreate({
      workspaceKind,
      workingDir,
      projectDir,
      remoteHostId,
      agentDeviceId,
      // SessionMeta 不携带显式绑定：显式身份必须先由 host 创建缝落行
      // （bootstrap / openSession），storage 只做路径兜底。
      mekaProjectId: null,
      mekaRoleId: null,
    });
    // 解析读的是当前账号的 Meka 项目注册表；写库用的是进入 create 时捕获的 client。
    // 中途换账号时不能把另一个账号的项目/角色绑定写进旧账号的行（与其它两条创建缝同口径）。
    if (this.deps.db() !== capturedClient) {
      throw new Error('Account changed while opening the session');
    }
    const binding = identity.mekaProjectId && identity.mekaRoleId
      ? { projectId: identity.mekaProjectId, roleId: identity.mekaRoleId,
          workspacePath: identity.projectDir ?? workingDir }
      : null;
    const rowWorkspaceKind = identity.workspaceKind;
    const rowProjectDir = identity.projectDir ?? projectDir;
    await db.insert(sessions).values({
      id: meta.id,
      title: meta.title,
      workingDir,
      workspaceKind: rowWorkspaceKind,
      projectDir: rowProjectDir,
      ...(binding ? { mekaProjectId: binding.projectId, mekaRoleId: binding.roleId } : {}),
      model: meta.model,
      providerId: meta.providerId?.trim() || null,
      effort: meta.effort ?? 'high',
      permissionMode: meta.permissionMode ?? 'ask',
      fastMode: meta.fastMode ?? false,
      planModeEnabled: meta.planMode ?? false,
      status: 'active',
      sdkSessionId: meta.sdkSessionId ?? null,
      agentKind: toDbKind(meta.agentKind),
      parentSessionId: meta.parentSessionId ?? null,
      // null = 本地 session (老 row 也是 null, 兼容); 非空 = 远端 host alias。
      // 与 localDb sessions:create 同一规范化:trim 后非空才算 remote,空串/空白落 null,
      // 避免 maker.createSession (maker:create-session / scheduler / Feishu / Orca 等入口)
      // 把空白 host 原样入库,导致 renderer 按 local 分组、maker 按 remote-like 处理的分裂。
      remoteHostId,
      agentDeviceId,
      source: meta.reviewMode === true ? 'review' : 'desktop',
      createdAt: now,
      updatedAt: now,
    });
    // 返回值与落库行保持一致：调用方的运行态看到的就是「移动后的 projectDir + 普通 kind」。
    const resolvedMeta: Omit<SessionMeta, 'createdAt' | 'updatedAt'> = binding
      ? { ...meta, workspaceKind: 'project', projectDir: binding.workspacePath }
      : meta;
    return { ...resolvedMeta, workDir: workingDir ?? '', createdAt: now, updatedAt: now };
  }

  async get(id: string): Promise<SessionMeta | null> {
    const db = this.deps.db().drizzle;
    const rows = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
    return rows[0] ? rowToMeta(rows[0]) : null;
  }

  /** Read the product lifecycle status without widening maker-core SessionMeta. */
  async getStatus(id: string): Promise<'active' | 'archived' | 'deleted' | null> {
    const db = this.deps.db().drizzle;
    const rows = await db
      .select({ status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, id))
      .limit(1);
    const status = rows[0]?.status;
    return status === 'active' || status === 'archived' || status === 'deleted' ? status : null;
  }

  async list(): Promise<SessionMeta[]> {
    const db = this.deps.db().drizzle;
    const rows = await db
      .select()
      .from(sessions)
      .where(inArray(sessions.source, DESKTOP_VISIBLE_SESSION_SOURCES));
    return rows.map(rowToMeta);
  }

  async update(id: string, patch: Partial<SessionMeta>, expected?: NativeSessionOwner): Promise<SessionMeta> {
    const db = this.deps.db().drizzle;
    const updateFields: Record<string, unknown> = { updatedAt: Date.now() };
    if (patch.title !== undefined) updateFields.title = patch.title;
    if (patch.model !== undefined) updateFields.model = patch.model;
    if (patch.sdkSessionId !== undefined) updateFields.sdkSessionId = patch.sdkSessionId;
    // DB 的 status 列 ('active'|'archived'|'deleted') 是产品归档语义, 走 IPC local-db:sessions:update,
    // 不在这里写 —— maker-core 接口已经移除了 status 字段。
    const result = await db.update(sessions).set(updateFields)
      .where(and(eq(sessions.id, id), nativeSessionOwnerMatches(expected))).run();
    if (expected && !result.changes) throw new Error('Native session ownership changed during persistence');
    // The write and its readback belong to the same captured database, even
    // when the active account changes while the write is settling.
    const rows = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
    if (!rows[0]) throw new Error(`Session ${id} not found after update`);
    return rowToMeta(rows[0]);
  }

  async compareAndClearSdkSessionId(
    id: string,
    expectedSdkSessionId: string,
    expected?: NativeSessionOwner,
  ): Promise<boolean> {
    const db = this.deps.db().drizzle;
    const result = await db
      .update(sessions)
      .set({ sdkSessionId: null, updatedAt: Date.now() })
      .where(and(eq(sessions.id, id), eq(sessions.sdkSessionId, expectedSdkSessionId), nativeSessionOwnerMatches(expected)))
      .run();
    return result.changes > 0;
  }

  async delete(id: string): Promise<void> {
    const db = this.deps.db().drizzle;
    await db.delete(sessions).where(eq(sessions.id, id));
    // 任务行已消失，偏好文件里的档位条目也就没有意义了（软删除保留行，故不在这里清理）。
    try {
      this.deps.pruneSessionContextBudget?.(id);
    } catch (error) {
      console.warn('[session-storage] pruning context window budget failed', {
        sessionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

