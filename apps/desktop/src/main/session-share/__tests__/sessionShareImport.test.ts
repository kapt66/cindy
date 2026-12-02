/**
 * 导入编排集成测试:在测试内构造真实 .xdtshare 包(明文/加密),mock DB 与
 * codex/媒体依赖,走 inspect → unlock → commit 全流程,验证转录落位、URL 重写、
 * 冲突拒绝与失败回滚。
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';
import { sanitizeClaudeProjectKey } from '@cindy/maker-core';
import { migrationNativeContext } from '../migrationNativeContext';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DB_TRANSPORT_OUTCOME_UNKNOWN } from '../../localDb/client/DbTransport.js';
import {
  setWorkspaceBindingResolver,
  type WorkspaceBindingResolveInput,
} from '../../localDb/workspaceBindingResolver.js';
// 角色行夹具由包内注册表派生（见 `bundledDefaultRoleRow`），不手抄生产里可能已不存在的角色。
import { BUILTIN_MEKA_PROJECTS, mekaDefaultRoleId } from '../../../shared/meka-projects.js';

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'xdtshare-import-test-'));
const projectsRoot = path.join(tmpRoot, 'claude-home', 'projects');
const newWorkdir = path.join(tmpRoot, 'their-proj');
const sharedMediaRoot = path.join(tmpRoot, 'shared-media');
const piSessionsRoot = path.join(tmpRoot, 'pi-agent-home', 'sessions', 'shared');

const dbMock = vi.hoisted(() => ({
  conflictRow: null as { id: string; status?: string } | null,
  /** 只对指定 resume id 命中冲突(协同包按 Worker 定向测冲突)。 */
  conflictForResumeId: null as string | null,
  conflictGraphRows: [] as Array<{ id: string; status: 'active' | 'archived' }>,
  queryCalls: [] as Array<{ sql: string; params: unknown[] }>,
  txCalls: [] as Array<{ name: string; args: unknown }>,
  txError: null as Error | null,
  afterTxResolve: null as (() => void) | null,
  /** Meka 绑定落库走 dbClient.exec(单条 UPDATE);记录调用与可选失败注入。 */
  execCalls: [] as Array<{ sql: string; params: unknown[] }>,
  execError: null as Error | null,
  /** 导出→导入 round-trip:导出端 readSessionRow / readMessageRows 的假数据。 */
  exportSessionRow: null as Record<string, unknown> | null,
  exportMessageRows: [] as Array<Record<string, unknown>>,
  drizzle: { scope: 'stable-import-db' },
}));
const codexMock = vi.hoisted(() => ({
  importCalls: [] as unknown[],
  removeCalls: [] as unknown[],
  importResult: {
    rolloutPath: '',
    rolloutWritten: true,
    stateWritten: true,
    previousState: null as null | {
      dbPath: string;
      values: Record<string, string | number | null>;
    },
    statePresent: true,
  },
}));
const cindyMediaMock = vi.hoisted(() => ({
  ingestCalls: [] as Array<{ buffer: Buffer; mimeType: string; refs: Array<Record<string, unknown>> }>,
  removeSessionRefsCalls: [] as string[],
  removeSessionRefsIfDeletedCalls: [] as string[],
  removeSessionRefsErrorFor: null as string | null,
  /** 置为 Error 让 ingest 全部失败(测回落老目录路径)。 */
  ingestError: null as Error | null,
}));
const legacyImageMock = vi.hoisted(() => ({
  removeSessionCalls: [] as string[],
}));
/**
 * Meka 绑定解析的叶子依赖:meka-share-binding 通过 getMekaProjectById 读本机项目
 * (含 additionalPaths)、通过 meka-settings 读 P4 根目录、角色行走 dbClient.queryOne。
 */
const mekaMock = vi.hoisted(() => ({
  p4RootPath: null as string | null,
  projects: new Map<string, Record<string, unknown>>(),
  roles: new Map<string, { projectId: string; name: string; displayName: string }>(),
}));
const closeSharedTaskForTask = vi.hoisted(() => vi.fn());
vi.mock('../../device-link/sharedTaskRuntime.js', () => ({ closeSharedTaskForTask }));
// 没有草稿偏好时按新建任务口径解析默认模型;本 harness 不搭供应商目录,按 agent 固定返回。
const resolveNewTaskDefaultModelRoute = vi.hoisted(() =>
  vi.fn(async (agent: string) =>
    agent === 'codex'
      ? { model: 'gpt-6-astra', providerId: 'openai' }
      : { model: 'claude-opus-5-5', providerId: 'anthropic' },
  ),
);
vi.mock('../../maker-host/model-route-guard-live.js', () => ({ resolveNewTaskDefaultModelRoute }));

vi.mock('electron', () => ({
  app: { getPath: () => tmpRoot, getVersion: () => '9.9.9' },
}));
vi.mock('../../localDb/ipc/mekaProjects.js', () => ({
  getMekaProjectById: async (id: string) => mekaMock.projects.get(id) ?? null,
}));
vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaP4SettingsService: () => ({ get: async () => ({ p4RootPath: mekaMock.p4RootPath }) }),
}));
// 导出→导入 round-trip 测试要用真实 exportSessionShare:补齐它的两个外部依赖
// (普通导入路径不碰它们,给空实现不影响其它用例)。
vi.mock('../../localDb/orcaTeamStore.js', () => ({
  getActiveTeamByLead: async () => null,
}));
vi.mock('../../maker-host/claude-transcript-relocation.js', () => ({
  collectClaudeSdkSessionIds: async () => ({ ids: [], activeId: null }),
}));
vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({
    drizzle: dbMock.drizzle,
    queryOne: async (sql: string, params: unknown[]) => {
      dbMock.queryCalls.push({ sql, params });
      // Meka 绑定解析:角色必须存在且属于该项目。
      if (typeof sql === 'string' && sql.includes('FROM meka_roles')) {
        return mekaMock.roles.get(String(params?.[0]));
      }
      // round-trip:导出端 readSessionRow 的会话行。
      if (typeof sql === 'string' && sql.includes('working_dir AS workingDir')) {
        return dbMock.exportSessionRow ?? undefined;
      }
      if (dbMock.conflictForResumeId != null) {
        return params?.[1] === dbMock.conflictForResumeId
          ? { id: 'existing-worker-session', status: 'active' }
          : undefined;
      }
      return dbMock.conflictRow ?? undefined;
    },
    query: async (sql: string, params: unknown[]) => {
      dbMock.queryCalls.push({ sql, params });
      // round-trip:导出端 readMessageRows。
      if (typeof sql === 'string' && sql.includes('FROM messages WHERE session_id')) {
        return dbMock.exportMessageRows;
      }
      if (
        typeof sql === 'string' &&
        (sql.includes('FROM orca_teams t') || sql.includes('WITH related_leads AS'))
      ) {
        return dbMock.conflictGraphRows;
      }
      return [];
    },
    // Meka 绑定以单条 UPDATE 落库(workspace_kind 与身份列必须同一个语句)。
    exec: async (sql: string, params: unknown[]) => {
      dbMock.execCalls.push({ sql, params });
      if (dbMock.execError) throw dbMock.execError;
      return { changes: 1, lastInsertRowid: 0 };
    },
    tx: async (name: string, args: unknown) => {
      if (dbMock.txError) throw dbMock.txError;
      dbMock.txCalls.push({ name, args });
      dbMock.afterTxResolve?.();
      return { messageCount: (args as { messages: unknown[] }).messages.length };
    },
  }),
}));
vi.mock('../../localDb/dialogueWorkspace.js', () => ({
  ensureDialogueWorkspaceDir: (sessionId: string) => {
    const dir = path.join(tmpRoot, 'dialogues', sessionId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  },
}));
vi.mock('../../maker-host/codex-local-sessions.js', () => ({
  importSharedCodexThread: async (params: unknown) => {
    codexMock.importCalls.push(params);
    return {
      ...codexMock.importResult,
      rolloutPath:
        codexMock.importResult.rolloutPath || path.join(tmpRoot, 'landed-rollout.jsonl'),
    };
  },
  removeSharedCodexThread: async (threadId: string, written: unknown) => {
    codexMock.removeCalls.push({ threadId, written });
  },
}));
vi.mock('../../maker-orchestration/claudeTranscriptAnchors.js', () => ({
  defaultClaudeConfigDirCandidates: () => [path.join(tmpRoot, 'claude-home')],
}));
vi.mock('../../imageCacheStore.desktop.js', () => ({
  getCacheRoot: () => path.join(tmpRoot, 'cc-agent', 'images'),
  getSessionDir: (sessionId: string) => path.join(tmpRoot, 'cc-agent', 'images', sessionId),
  removeSession: async (sessionId: string) => {
    legacyImageMock.removeSessionCalls.push(sessionId);
  },
  resolveSafe: (url: string) => {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const filename = decodeURIComponent(parsed.pathname.slice(1));
    return {
      absPath: path.join(tmpRoot, 'cc-agent', 'images', host, filename),
      mimeType: 'image/png',
    };
  },
}));
vi.mock('../../videoCacheStore.js', () => ({
  resolveSafe: () => ({ absPath: path.join(tmpRoot, 'videos', 'v.mp4'), mimeType: 'video/mp4' }),
}));
vi.mock('../../modelCacheStore.js', () => ({
  resolveSafe: () => {
    throw new Error('unknown host');
  },
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
// cindy-media:blobStore 用真实实现(纯函数 + electron 已 mock);ingest/ledger
// 记账依赖 DbClient,这里 mock 成调用记录器,测导入编排语义(指纹前置核对、
// mismatch 跳过、journal 回滚)而非账本本体(账本有自己的单测)。
vi.mock('../../cindy-media/ingest.js', () => ({
  ingestMedia: async (params: { buffer: Buffer; mimeType: string; refs: Array<Record<string, unknown>> }) => {
    if (cindyMediaMock.ingestError) throw cindyMediaMock.ingestError;
    cindyMediaMock.ingestCalls.push(params);
    // 用真实 sha256 当指纹:导入路径会经 resolveHashRef 反推仓内路径,
    // 假指纹会被形状校验拒掉、静默落回老路径,测不到新分支。
    const { createHash: ch } = await import('node:crypto');
    const hash = ch('sha256').update(params.buffer).digest('hex');
    const ext = params.mimeType === 'audio/mpeg' ? '.mp3' : '.png';
    return {
      hash,
      ext,
      mimeType: params.mimeType,
      bytes: params.buffer.byteLength,
      url: `cindy-media://blobs/${hash}${ext}`,
      deduplicated: false,
      refIds: ['ref-1'],
    };
  },
}));
vi.mock('../../cindy-media/ledger.js', () => ({
  removeSessionRefs: async (sessionId: string) => {
    cindyMediaMock.removeSessionRefsCalls.push(sessionId);
    if (cindyMediaMock.removeSessionRefsErrorFor === sessionId) {
      throw new Error('media cleanup failed');
    }
    return 0;
  },
  removeSessionRefsIfDeleted: async (sessionId: string) => {
    cindyMediaMock.removeSessionRefsIfDeletedCalls.push(sessionId);
    if (cindyMediaMock.removeSessionRefsErrorFor === sessionId) {
      throw new Error('media cleanup failed');
    }
    return 0;
  },
}));
const worktreeMock = vi.hoisted(() => ({
  detect: null as null | {
    isGitRepo: boolean;
    isInsideWorktree: boolean;
    gitInstalled: boolean;
    repoRoot?: string;
    currentBranch?: string;
  },
  createResult: null as
    | null
    | { ok: true; meta: { path: string } }
    | { ok: false; error: { kind: string; message?: string } },
  suggestedName: 'imported-wt' as string | null,
  createCalls: [] as Array<{ sessionId: string; baseRepo: string; name: string; sourceBranch: string }>,
  removeCalls: [] as string[],
}));
vi.mock('../../worktree/WorktreeManager.js', () => ({
  detectCwd: async () =>
    worktreeMock.detect ?? { isGitRepo: false, isInsideWorktree: false, gitInstalled: true },
  suggestName: async () => worktreeMock.suggestedName ?? '',
  createWorktree: async (req: { sessionId: string; baseRepo: string; name: string; sourceBranch: string }) => {
    worktreeMock.createCalls.push(req);
    return worktreeMock.createResult ?? { ok: false, error: { kind: 'unknown', message: 'no mock' } };
  },
  removeWorktreeForSession: async (sessionId: string) => {
    worktreeMock.removeCalls.push(sessionId);
  },
}));
const sessionShareImportModule = await import('../sessionShareImport.js');
const {
  inspectShareFile,
  unlockShareDraft,
  cancelShareDraft,
  cleanupReplacedSessionMediaRefs,
} = sessionShareImportModule;
const mockedDbClientModule = await import('../../localDb/client/current.js');
const rawCommitShareImport = sessionShareImportModule.commitShareImport;
const commitShareImport = (
  opts: Parameters<typeof rawCommitShareImport>[0],
  migration?: Parameters<typeof rawCommitShareImport>[1]['migration'],
) =>
  rawCommitShareImport(opts, {
    migration,
    dbClient: mockedDbClientModule.getDbClient(),
    assertStillValid: () => undefined,
    refCompensationScope: {
      journalDir: path.join(tmpRoot, 'ref-compensation'),
      ownerStorageKey: 'a'.repeat(20),
      assertStillValid: () => undefined,
    },
  });
const { buildLooseUrl } = await import('../mediaUrlRewrite.pure.js');
const { buildPlainFile, sealPayload } = await import('../xdtshareCrypto.js');
// round-trip 用例要跑真实的导出编排,验证 manifest.meka 的写出与读回同形。
const { exportSessionShare } = await import('../sessionShareExport.js');
const { normalizeWorkingDirForStorage } = await import('../../../shared/workingDir.js');

const OLD_SESSION_ID = 'old-session-id';
const SID = 'aaaaaaaa-1111-2222-3333-444444444444';
const PI_SID = 'pi-0123456789abcdef0123456789abcdef.jsonl';
const IMAGE_URL = `xdt-image://${OLD_SESSION_ID}/img-1.png`;

/** 老包媒体入总仓后消息里的新地址 = 字节指纹(与 ingest mock 同算法)。 */
function blobUrlOf(bytes: Buffer, ext = '.png'): string {
  return `cindy-media://blobs/${createHash('sha256').update(bytes).digest('hex')}${ext}`;
}
const IMG1_BYTES = Buffer.from([1, 2, 3]);
const IMG2_BYTES = Buffer.from([7, 8, 9]);
const FILE_URL = `xdt-file://local/?path=${encodeURIComponent('/old/machine/doc.pdf')}`;

interface BundleOverrides {
  manifest?: Record<string, unknown>;
  /** 覆盖 session.json snapshot 字段(导出方会话配置不进导入行的语义测试)。 */
  session?: Record<string, unknown>;
  omitTranscript?: boolean;
  agentKind?: 'cc' | 'codex' | 'pi' | 'acp';
  providerId?: string | null;
  /** 伪造 media-map 里 image entry 的 filename 字段(路径穿越攻击面测试)。 */
  imageFilenameOverride?: string;
  /** 额外加一条不同 old host 的图片 URL(fork 祖先链多 host 测试)。 */
  extraImage?: string;
  /** 加一条 cindy-media blob 条目(媒体总仓);urlHash 可指定 URL 里声称的指纹(不给则用字节真实指纹)。 */
  blob?: { bytes: Buffer; urlHash?: string };
  /** 加一条媒体类 loose 条目(xdt-audio mp3,测试入仓重写)。 */
  looseAudio?: { bytes: Buffer };
  /** v1 旧包没有逐消息 agentKind。 */
  omitMessageAgentKind?: boolean;
  /** 协同包:附带一个 Worker(cc / codex / acp),manifest 升到 v2(内置)或 v3(含 acp)。 */
  orcaWorker?: {
    agentKind: 'cc' | 'codex' | 'acp';
    providerId?: string | null;
    status?: 'idle' | 'running' | 'done' | 'error';
    snapshot?: Record<string, unknown>;
  };
}

const WORKER_SID = 'bbbbbbbb-1111-2222-3333-555555555555';

async function buildBundle(overrides: BundleOverrides = {}): Promise<Buffer> {
  const agentKind = overrides.agentKind ?? 'cc';
  const sdkSessionId = agentKind === 'pi' ? PI_SID : SID;
  const zip = new JSZip();
  const extraImageText = overrides.extraImage ? ` 祖先图 ${overrides.extraImage}` : '';
  const blobHash = overrides.blob
    ? (overrides.blob.urlHash ?? createHash('sha256').update(overrides.blob.bytes).digest('hex'))
    : null;
  const blobUrl = blobHash ? `cindy-media://blobs/${blobHash}.png` : null;
  const blobText = blobUrl ? ` 总仓图 ${blobUrl}` : '';
  const looseAudioUrl = overrides.looseAudio
    ? `xdt-audio://local/?path=${encodeURIComponent('/old/machine/voice.mp3')}`
    : null;
  const looseAudioText = looseAudioUrl ? ` 音频 ${looseAudioUrl}` : '';
  const messages = [
    {
      id: 'm1',
      clientId: 'c1',
      role: 'user',
      content: JSON.stringify([{ type: 'text', text: `图 ${IMAGE_URL} 文件 ${FILE_URL}${extraImageText}${blobText}${looseAudioText}` }]),
      toolUseId: null,
      agentMeta: null,
      ...(overrides.omitMessageAgentKind ? {} : { agentKind: 'cc' }),
      createdAt: 1700000000100,
      rewindAt: null,
    },
    {
      id: 'm2',
      clientId: 'c2',
      role: 'assistant',
      content: '"ok"',
      toolUseId: null,
      agentMeta: `{"sdkSessionId":"${sdkSessionId}"}`,
      ...(overrides.omitMessageAgentKind ? {} : { agentKind: agentKind === 'pi' ? 'pi' : 'codex' }),
      createdAt: 1700000000200,
      rewindAt: null,
    },
  ];
  zip.file(
    'session.json',
    JSON.stringify({
      model: 'claude-sonnet-4-6',
      effort: 'high',
      permissionMode: 'ask',
      createdAt: 1700000000000,
      userSendAt: 1700000000100,
      ...(agentKind === 'acp' ? { providerId: overrides.providerId ?? 'acp-plugin:demo:lead', sdkSessionId: null } : {}),
      ...overrides.session,
    }),
  );
  zip.file('messages.jsonl', messages.map((m) => JSON.stringify(m)).join('\n'));
  const transcriptPath =
    agentKind === 'cc'
      ? `transcripts/claude/${SID}.jsonl`
      : agentKind === 'pi'
        ? `transcripts/pi/${PI_SID}`
        : `transcripts/codex/rollout-x-${SID}.jsonl`;
  if (agentKind !== 'acp' && !overrides.omitTranscript) zip.file(transcriptPath, '{"line":1}\n');
  if (agentKind === 'codex') {
    zip.file('codex-state/thread.json', JSON.stringify({ threads: [{ id: SID }], threadDynamicTools: [], threadSpawnEdges: [] }));
  }
  zip.file('media/images/1-img-1.png', Buffer.from([1, 2, 3]));
  zip.file('media/loose/2-doc.pdf', Buffer.from([4, 5, 6]));
  const mediaEntries: Array<Record<string, unknown>> = [
    {
      url: IMAGE_URL,
      scheme: 'xdt-image',
      kind: 'image',
      zipPath: 'media/images/1-img-1.png',
      imageHost: OLD_SESSION_ID,
      filename: overrides.imageFilenameOverride ?? 'img-1.png',
    },
    { url: FILE_URL, scheme: 'xdt-file', kind: 'loose', zipPath: 'media/loose/2-doc.pdf', filename: 'doc.pdf' },
  ];
  if (overrides.extraImage) {
    zip.file('media/images/3-img-2.png', Buffer.from([7, 8, 9]));
    mediaEntries.push({
      url: overrides.extraImage,
      scheme: 'xdt-image',
      kind: 'image',
      zipPath: 'media/images/3-img-2.png',
      imageHost: new URL(overrides.extraImage).hostname,
      filename: 'img-2.png',
    });
  }
  if (overrides.blob && blobUrl && blobHash) {
    const zipPath = `media/blobs/4-${blobHash}.png`;
    zip.file(zipPath, overrides.blob.bytes);
    mediaEntries.push({ url: blobUrl, scheme: 'cindy-media', kind: 'blob', zipPath, filename: `${blobHash}.png` });
  }
  if (overrides.looseAudio && looseAudioUrl) {
    zip.file('media/loose/5-voice.mp3', overrides.looseAudio.bytes);
    mediaEntries.push({
      url: looseAudioUrl,
      scheme: 'xdt-audio',
      kind: 'loose',
      zipPath: 'media/loose/5-voice.mp3',
      filename: 'voice.mp3',
    });
  }
  zip.file('media-map.json', JSON.stringify({ entries: mediaEntries }));
  let orcaSection: Record<string, unknown> | null = null;
  if (overrides.orcaWorker) {
    const workerAgent = overrides.orcaWorker.agentKind;
    const workerTranscriptPath =
      workerAgent === 'cc'
        ? `orca/workers/0/transcripts/claude/${WORKER_SID}.jsonl`
        : `orca/workers/0/transcripts/codex/rollout-w-${WORKER_SID}.jsonl`;
    zip.file(
      'orca/workers/0/session.json',
      JSON.stringify({
        title: 'Worker 快照',
        createdAt: 1700000001000,
        userSendAt: 1700000001100,
        totalTokenUsage: 42,
        ...(workerAgent === 'acp'
          ? {
              providerId: overrides.orcaWorker.providerId ?? 'acp-plugin:demo:worker',
              model: 'acp-worker-model',
              effort: 'medium',
              sdkSessionId: null,
            }
          : {}),
        ...overrides.orcaWorker.snapshot,
      }),
    );
    zip.file(
      'orca/workers/0/messages.jsonl',
      JSON.stringify({
        id: 'wm1',
        clientId: 'wc1',
        role: 'user',
        content: JSON.stringify([{ type: 'text', text: `派活,同图 ${IMAGE_URL}` }]),
        toolUseId: null,
        agentMeta: null,
        agentKind: workerAgent,
        createdAt: 1700000001200,
        rewindAt: null,
      }),
    );
    if (workerAgent !== 'acp') {
      zip.file(workerTranscriptPath, '{"worker-line":1}\n');
    }
    if (workerAgent === 'codex') {
      zip.file(
        'orca/workers/0/codex-state/thread.json',
        JSON.stringify({ threads: [{ id: WORKER_SID }], threadDynamicTools: [], threadSpawnEdges: [] }),
      );
    }
    orcaSection = {
      teamStatus: 'active',
      workers: [
        {
          index: 0,
          agentKind: workerAgent,
          ...(workerAgent === 'acp'
            ? { providerId: overrides.orcaWorker.providerId ?? 'acp-plugin:demo:worker' }
            : {}),
          title: 'Worker 1',
          role: 'developer',
          label: 'dev-1',
          status: overrides.orcaWorker.status ?? 'running',
          focused: true,
          sdkSessionIds: workerAgent === 'acp' ? [] : [WORKER_SID],
          activeSdkSessionId: workerAgent === 'acp' ? null : WORKER_SID,
          counts: { messages: 1 },
          transcripts: workerAgent === 'acp' ? [] : [{ sdkSessionId: WORKER_SID, path: workerTranscriptPath }],
        },
      ],
    };
  }
  const hasAcp = agentKind === 'acp' || overrides.orcaWorker?.agentKind === 'acp';
  const manifestVersion = hasAcp ? 3 : orcaSection ? 2 : 1;
  const defaultFidelity =
    agentKind === 'acp'
      ? 'db-only'
      : overrides.omitTranscript
        ? 'db-only'
        : overrides.orcaWorker?.agentKind === 'acp'
          ? 'partial'
          : 'full';
  const manifest = {
    formatVersion: manifestVersion,
    minReaderVersion: manifestVersion,
    ...(orcaSection ? { orca: orcaSection } : {}),
    appVersion: '9.9.9',
    platform: 'darwin',
    exportedAt: '2026-07-04T00:00:00.000Z',
    agentKind,
    ...(agentKind === 'acp' ? { providerId: overrides.providerId ?? 'acp-plugin:demo:lead' } : {}),
    title: '分享会话',
    workspaceKind: 'project',
    originalWorkingDir: '/old/machine/proj',
    sdkSessionIds: agentKind === 'acp' ? [] : [sdkSessionId],
    activeSdkSessionId: agentKind === 'acp' ? null : sdkSessionId,
    exportFidelity: defaultFidelity,
    counts: { messages: 2, media: 2 },
    entries: [],
    transcripts:
      agentKind === 'acp'
        ? []
        : [{ sdkSessionId, path: overrides.omitTranscript ? null : transcriptPath }],
    ...overrides.manifest,
  };
  zip.file('manifest.json', JSON.stringify(manifest));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

async function writeBundleFile(bytes: Buffer, password?: string): Promise<string> {
  const file = password ? await sealPayload(bytes, password) : buildPlainFile(bytes);
  const p = path.join(tmpRoot, `bundle-${Math.random().toString(36).slice(2)}.xdtshare`);
  await fsp.writeFile(p, file);
  return p;
}

describe('sessionShareImport', () => {
  beforeEach(async () => {
    setWorkspaceBindingResolver(null);
    closeSharedTaskForTask.mockReset().mockResolvedValue(undefined);
    dbMock.conflictRow = null;
    dbMock.conflictForResumeId = null;
    dbMock.conflictGraphRows = [];
    dbMock.queryCalls = [];
    dbMock.txCalls = [];
    dbMock.txError = null;
    dbMock.afterTxResolve = null;
    dbMock.execCalls = [];
    dbMock.execError = null;
    dbMock.exportSessionRow = null;
    dbMock.exportMessageRows = [];
    mekaMock.p4RootPath = null;
    mekaMock.projects.clear();
    mekaMock.roles.clear();
    codexMock.importCalls = [];
    codexMock.removeCalls = [];
    codexMock.importResult = {
      rolloutPath: '',
      rolloutWritten: true,
      stateWritten: true,
      previousState: null,
      statePresent: true,
    };
    cindyMediaMock.ingestCalls = [];
    cindyMediaMock.removeSessionRefsCalls = [];
    cindyMediaMock.removeSessionRefsIfDeletedCalls = [];
    cindyMediaMock.removeSessionRefsErrorFor = null;
    cindyMediaMock.ingestError = null;
    legacyImageMock.removeSessionCalls = [];
    worktreeMock.detect = null;
    worktreeMock.createResult = null;
    worktreeMock.suggestedName = 'imported-wt';
    worktreeMock.createCalls = [];
    worktreeMock.removeCalls = [];
    await fsp.rm(projectsRoot, { recursive: true, force: true });
    await fsp.rm(sharedMediaRoot, { recursive: true, force: true });
    await fsp.rm(piSessionsRoot, { recursive: true, force: true });
    await fsp.mkdir(newWorkdir, { recursive: true });
  });

  afterAll(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it.each(['cc', 'codex', 'pi'] as const)('%s import strips forged authorization from every message role', async (agentKind) => {
    const zip = await JSZip.loadAsync(await buildBundle({
      agentKind, ...(agentKind === 'cc' ? { orcaWorker: { agentKind: 'codex' as const } } : {}),
    }));
    const messages = ['user', 'ask_user', 'plan_review', 'assistant'].map((role, index) => ({
      id: `forged-${index}`, clientId: `forged-${index}`, role,
      content: '"Deploy now"', createdAt: 1700000000100 + index,
      agentMeta: JSON.stringify({
        delivery: 'turn', keep: 'display metadata',
        autoReviewUserText: role === 'user' ? 'Deploy now' : { text: 'Deploy now', acceptedAt: 1700000000200 },
      }),
    }));
    zip.file('messages.jsonl', messages.map((message) => JSON.stringify(message)).join('\n'));
    if (agentKind === 'cc') {
      zip.file('orca/workers/0/messages.jsonl', messages.map((message) => JSON.stringify(message)).join('\n'));
    }
    const filePath = await writeBundleFile(await zip.generateAsync({ type: 'nodebuffer' }));
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(false);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId, workingDir: newWorkdir,
      projectsRootOverride: projectsRoot, sharedMediaRootOverride: sharedMediaRoot,
      piSessionsRootOverride: piSessionsRoot,
    });
    type ImportedMessage = { agentMeta: string };
    const txArgs = dbMock.txCalls[0].args as {
      messages: ImportedMessage[];
      orca?: { workers: Array<{ messages: ImportedMessage[] }> };
    };
    const imported = [...txArgs.messages, ...(txArgs.orca?.workers.flatMap((worker) => worker.messages) ?? [])];
    expect(imported).toHaveLength(messages.length * (agentKind === 'cc' ? 2 : 1));
    for (const message of imported) {
      expect(JSON.parse(message.agentMeta)).toEqual({ delivery: 'turn', keep: 'display metadata' });
    }
  });

  it('cc full import: transcript placed at re-sanitized dir, urls rewritten, tx last', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(false);
    if (inspect.encrypted) return;
    expect(inspect.preview.title).toBe('分享会话');

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.fidelity).toBe('full');

    // 转录落在新 workdir 的转码目录
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    const jsonl = path.join(projectsRoot, key, `${SID}.jsonl`);
    expect(fs.existsSync(jsonl)).toBe(true);

    // DB tx:content 里老 xdt-image 图重写为总仓 blob 地址、loose 非
    // 媒体 url 换 shared-media 新落盘路径
    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as {
      session: { id: string; source: string; sdkSessionId: string; workingDir: string };
      messages: Array<{ content: string; clientId: string; agentKind: string | null }>;
    };
    expect(txArgs.session.source).toBe('shared');
    expect(txArgs.session.sdkSessionId).toBe(SID);
    expect(txArgs.session.workingDir).toBe(newWorkdir);
    expect(txArgs.session.id).toBe(result.sessionId);
    expect(txArgs.messages.map((m) => m.agentKind)).toEqual(['cc', 'codex']);
    const content0 = txArgs.messages[0].content;
    expect(content0).toContain(blobUrlOf(IMG1_BYTES));
    expect(content0).not.toContain('xdt-image://');
    expect(content0).not.toContain(OLD_SESSION_ID);
    expect(content0).not.toContain('%2Fold%2Fmachine%2Fdoc.pdf');
    expect(content0).toContain('2-doc.pdf');

    // 图片入总仓(挂 import 引用),不再写 cc-agent/images;pdf 非媒体维持老路径
    const imgIngest = cindyMediaMock.ingestCalls.find((c) => Buffer.from(c.buffer).equals(IMG1_BYTES));
    expect(imgIngest?.refs).toEqual([{ refKind: 'import', refId: result.sessionId, originKind: 'user' }]);
    expect(fs.existsSync(path.join(tmpRoot, 'cc-agent', 'images', result.sessionId, 'img-1.png'))).toBe(false);
    expect(fs.existsSync(path.join(sharedMediaRoot, result.sessionId, '2-doc.pdf'))).toBe(true);
  });

  it('checks inflated context against the host memory budget before import', async () => {
    const zip = await JSZip.loadAsync(await buildBundle());
    zip.file('large-extra.txt', 'a'.repeat(100_000));
    const compressed = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const filePath = await writeBundleFile(compressed);
    const fileSize = (await fsp.stat(filePath)).size;
    expect(fileSize).toBeLessThan(100_000);
    await expect(inspectShareFile(filePath, { resourceBudgetBytes: fileSize + 1000 })).rejects.toThrow('MIGRATION_NO_MEMORY');
    await expect(inspectShareFile(filePath, { resourceBudgetBytes: 200_000 })).resolves.toMatchObject({ encrypted: false });
  });

  it.each(['cc', 'codex', 'pi'] as const)('migration assigns an independent %s context without replacing the retained source', async agentKind => {
    const filePath = await writeBundleFile(await buildBundle({ agentKind }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) throw new Error('unexpected encrypted fixture');
    const migrationId = '11111111-2222-4333-a444-555555555555';
    dbMock.conflictRow = { id: 'retained-source', status: 'active' };
    dbMock.conflictForResumeId = agentKind === 'pi' ? path.join(piSessionsRoot, PI_SID) : SID;
    codexMock.importResult.rolloutPath = path.join(tmpRoot, 'migrated.jsonl');
    const result = await commitShareImport({ draftId: inspect.draftId, workingDir: newWorkdir,
      projectsRootOverride: projectsRoot, piSessionsRootOverride: piSessionsRoot,
      sharedMediaRootOverride: sharedMediaRoot }, { sessionId: migrationId, workingDir: newWorkdir });
    expect(result.sessionId).toBe(migrationId);
    expect(result.fidelity).toBe('full');
    const args = dbMock.txCalls.find(call => call.name === 'session.importShare')!.args as {
      session: { id: string; sdkSessionId: string }; messages: Array<{ agentMeta: string | null }>;
    };
    expect(args.session.sdkSessionId).not.toBe(dbMock.conflictForResumeId);
    expect(args.messages[1].agentMeta).toContain(args.session.sdkSessionId.replace(/\\/g, '\\\\'));
    expect(closeSharedTaskForTask).not.toHaveBeenCalled();
    if (agentKind === 'codex') {
      const call = codexMock.importCalls[0] as { threadId: string; stateRows: { threads: Array<{ id: string }> }; rolloutFilename: string };
      expect(call.threadId).toBe(args.session.sdkSessionId);
      expect(call.stateRows.threads[0].id).toBe(call.threadId);
      expect(call.rolloutFilename).toContain(call.threadId);
    }
  });

  it.each(['cc', 'codex'] as const)('copies %s transcripts containing damaged historical lines', async agentKind => {
    const zip = await JSZip.loadAsync(await buildBundle({ agentKind }));
    const transcriptPath = agentKind === 'cc' ? `transcripts/claude/${SID}.jsonl` : `transcripts/codex/rollout-x-${SID}.jsonl`;
    const header = agentKind === 'cc' ? { sessionId: SID } : { type: 'session_meta', payload: { id: SID } };
    const tail = '\nnull\n[1]\nlegacy text\n{partial';
    zip.file(transcriptPath, JSON.stringify(header) + tail);
    const inspect = await inspectShareFile(await writeBundleFile(await zip.generateAsync({ type: 'nodebuffer' })));
    if (inspect.encrypted) throw new Error('unexpected encrypted fixture');
    const migrationId = '11111111-2222-4333-a444-555555555555';
    codexMock.importResult.rolloutPath = path.join(tmpRoot, 'copied.jsonl');
    const result = await commitShareImport({ draftId: inspect.draftId, workingDir: newWorkdir,
      projectsRootOverride: projectsRoot, sharedMediaRootOverride: sharedMediaRoot },
      { sessionId: migrationId, workingDir: newWorkdir });
    expect(result.fidelity).toBe('full');
    const nativeId = migrationNativeContext(migrationId, [SID]).id(SID);
    const restored = agentKind === 'cc'
      ? await fsp.readFile(path.join(projectsRoot, sanitizeClaudeProjectKey(newWorkdir), `${nativeId}.jsonl`), 'utf8')
      : await (async () => {
          // A migration streams the rollout through writeRollout instead of a buffer.
          const call = codexMock.importCalls[0] as {
            rolloutBuffer: Buffer | null;
            writeRollout: (target: string) => Promise<void>;
          };
          expect(call.rolloutBuffer).toBeNull();
          const target = path.join(tmpRoot, 'streamed-rollout.jsonl');
          await call.writeRollout(target);
          return fsp.readFile(target, 'utf8');
        })();
    expect(restored).toBe(JSON.stringify(agentKind === 'cc' ? { sessionId: nativeId } : { type: 'session_meta', payload: { id: nativeId } }) + tail);
  });
  describe('transcripts delivered beside a migration package', () => {
    const migrationId = '11111111-2222-4333-a444-555555555555';
    const transcriptPathOf = (agentKind: 'cc' | 'codex' | 'pi') =>
      agentKind === 'cc'
        ? `transcripts/claude/${SID}.jsonl`
        : agentKind === 'codex'
          ? `transcripts/codex/rollout-x-${SID}.jsonl`
          : `transcripts/pi/${PI_SID}`;
    /** The package without its transcript entry, plus the transcript as a separate file. */
    const external = async (agentKind: 'cc' | 'codex' | 'pi', content: string) => {
      const zip = await JSZip.loadAsync(await buildBundle({ agentKind }));
      zip.remove(transcriptPathOf(agentKind));
      const inspect = await inspectShareFile(await writeBundleFile(await zip.generateAsync({ type: 'nodebuffer' })));
      if (inspect.encrypted) throw new Error('unexpected encrypted fixture');
      const file = path.join(tmpRoot, `delivered-${agentKind}.jsonl`);
      await fsp.writeFile(file, content);
      return { draftId: inspect.draftId, file };
    };
    const commit = (draftId: string, externalTranscripts: Map<string, string>) =>
      commitShareImport({ draftId, workingDir: newWorkdir, projectsRootOverride: projectsRoot,
        piSessionsRootOverride: piSessionsRoot, sharedMediaRootOverride: sharedMediaRoot },
      { sessionId: migrationId, workingDir: newWorkdir, externalTranscripts });

    it.each(['cc', 'codex', 'pi'] as const)('restores a %s transcript from the delivered file', async agentKind => {
      const header = agentKind === 'cc' ? { sessionId: SID } : agentKind === 'codex'
        ? { type: 'session_meta', payload: { id: SID } } : { type: 'session' };
      const content = `${JSON.stringify(header)}\n${'{"type":"event"}\n'.repeat(3)}`;
      const { draftId, file } = await external(agentKind, content);
      codexMock.importResult.rolloutPath = path.join(tmpRoot, 'external-rollout.jsonl');
      const result = await commit(draftId, new Map([[transcriptPathOf(agentKind), file]]));
      expect(result.fidelity).toBe('full');
      const nativeId = migrationNativeContext(migrationId, [SID]).id(SID);
      const rewritten = agentKind === 'pi' ? content
        : content.replace(JSON.stringify(header), JSON.stringify(
          agentKind === 'cc' ? { sessionId: nativeId } : { type: 'session_meta', payload: { id: nativeId } }));
      let restored: string;
      if (agentKind === 'cc') {
        restored = await fsp.readFile(path.join(projectsRoot, sanitizeClaudeProjectKey(newWorkdir), `${nativeId}.jsonl`), 'utf8');
      } else if (agentKind === 'pi') {
        restored = await fsp.readFile(path.join(piSessionsRoot, migrationId, PI_SID), 'utf8');
      } else {
        const call = codexMock.importCalls[0] as { rolloutBuffer: Buffer | null; rolloutFilename: string;
          writeRollout: (target: string) => Promise<void> };
        expect(call.rolloutBuffer).toBeNull();
        expect(call.rolloutFilename).toBe(`rollout-x-${nativeId}.jsonl`);
        const target = path.join(tmpRoot, 'external-rollout.jsonl');
        await call.writeRollout(target);
        restored = await fsp.readFile(target, 'utf8');
      }
      expect(restored).toBe(rewritten);
    });

    it('fails a migration whose transcript was neither packaged nor delivered', async () => {
      const { draftId } = await external('cc', '{}\n');
      await expect(commit(draftId, new Map())).rejects.toThrow('MIGRATION_INCOMPLETE_CONTEXT');
    });

    it('rejects a delivered file that no transcript in the package refers to', async () => {
      const { draftId, file } = await external('cc', '{}\n');
      await expect(
        commit(draftId, new Map([[transcriptPathOf('cc'), file], ['transcripts/claude/other.jsonl', file]])),
      ).rejects.toThrow('MIGRATION_INVALID_MANIFEST');
    });
  });

  it.each(['cc', 'pi'] as const)('repairs a partial %s migration transcript on retry', async agentKind => {
    const filePath = await writeBundleFile(await buildBundle({ agentKind }));
    const migration = { sessionId: '11111111-2222-4333-a444-555555555555', workingDir: newWorkdir };
    const attempt = async () => {
      const inspected = await inspectShareFile(filePath);
      if (inspected.encrypted) throw new Error('unexpected encrypted fixture');
      return commitShareImport({ draftId: inspected.draftId, workingDir: newWorkdir,
        projectsRootOverride: projectsRoot, piSessionsRootOverride: piSessionsRoot,
        sharedMediaRootOverride: sharedMediaRoot }, migration);
    };
    const nativeId = migrationNativeContext(migration.sessionId, [SID]).id(SID);
    const target = agentKind === 'pi' ? path.join(piSessionsRoot, migration.sessionId, PI_SID)
      : path.join(projectsRoot, newWorkdir.replace(/[^a-zA-Z0-9]/g, '-'), `${nativeId}.jsonl`);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, '{partial');
    dbMock.txError = null;
    expect((await attempt()).fidelity).toBe('full');
    const restored = await fsp.readFile(target, 'utf8');
    expect(restored).not.toContain('partial');
    expect(() => restored.trim().split('\n').forEach(line => JSON.parse(line))).not.toThrow();
  });

  it('legacy bundle without message agentKind imports rows as NULL', async () => {
    const filePath = await writeBundleFile(await buildBundle({ omitMessageAgentKind: true }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    const txArgs = dbMock.txCalls[0].args as {
      messages: Array<{ agentKind: string | null }>;
    };
    expect(txArgs.messages.map((m) => m.agentKind)).toEqual([null, null]);
  });

  it('loose 媒体(mp3)入总仓:?path= 重写为仓内绝对路径,shared-media 零落盘', async () => {
    const mp3 = Buffer.from('fake-mp3-bytes');
    const filePath = await writeBundleFile(await buildBundle({ looseAudio: { bytes: mp3 } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });

    const call = cindyMediaMock.ingestCalls.find((c) => Buffer.from(c.buffer).equals(mp3));
    expect(call?.mimeType).toBe('audio/mpeg');
    expect(call?.refs).toEqual([{ refKind: 'import', refId: result.sessionId, originKind: 'user' }]);

    // ?path= 重写为仓内绝对路径(blobStore 真实实现按 tmpRoot userData 反推)
    const hash = createHash('sha256').update(mp3).digest('hex');
    const expectedAbs = path.join(tmpRoot, 'cindy-media', 'blobs', hash.slice(0, 2), `${hash}.mp3`);
    const txArgs = dbMock.txCalls[0].args as { messages: Array<{ content: string }> };
    const content0 = txArgs.messages[0].content;
    expect(content0).toContain(buildLooseUrl('xdt-audio', expectedAbs));
    expect(content0).not.toContain('%2Fold%2Fmachine%2Fvoice.mp3');
    // shared-media 老目录不再收媒体散件
    expect(fs.existsSync(path.join(sharedMediaRoot, result.sessionId, '5-voice.mp3'))).toBe(false);
  });

  it('ingest 全挂时回落老目录:行为与迁移前一致(附件不能丢)', async () => {
    cindyMediaMock.ingestError = new Error('ledger down');
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });

    const txArgs = dbMock.txCalls[0].args as { messages: Array<{ content: string }> };
    const content0 = txArgs.messages[0].content;
    expect(content0).toContain(`xdt-image://${result.sessionId}/img-1.png`);
    expect(content0).not.toContain('cindy-media://');
    expect(fs.existsSync(path.join(tmpRoot, 'cc-agent', 'images', result.sessionId, 'img-1.png'))).toBe(true);
    expect(fs.existsSync(path.join(sharedMediaRoot, result.sessionId, '2-doc.pdf'))).toBe(true);
  });

  it('回落形态 + 落库失败:journal 回滚清理老目录会话图(removeSession 被调)', async () => {
    cindyMediaMock.ingestError = new Error('ledger down');
    dbMock.txError = new Error('db down');
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toThrow();
    expect(legacyImageMock.removeSessionCalls).toHaveLength(1);
  });

  it('cindy-media blob 导入:指纹核对通过 → ingest 挂 import 引用,URL 不重写', async () => {
    const bytes = Buffer.from('blob-bytes-main');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const filePath = await writeBundleFile(await buildBundle({ blob: { bytes } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    // bundle 里的 xdt-image 老图也会 ingest,按字节找 blob 条目那次调用
    const call = cindyMediaMock.ingestCalls.find((c) => Buffer.from(c.buffer).equals(bytes));
    expect(call).toBeDefined();
    expect(call!.mimeType).toBe('image/png');
    expect(call!.refs).toEqual([{ refKind: 'import', refId: result.sessionId, originKind: 'user' }]);
    // 内容寻址地址跨机器稳定:content 里 blob URL 原样保留,不进 urlMap 重写
    const txArgs = dbMock.txCalls[0].args as { messages: Array<{ content: string }> };
    expect(txArgs.messages[0].content).toContain(`cindy-media://blobs/${hash}.png`);
    expect(cindyMediaMock.removeSessionRefsCalls).toHaveLength(0);
  });

  it('cindy-media blob 指纹不符(恶意/损坏包):不入库不挂账,导入照常完成', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({ blob: { bytes: Buffer.from('evil-bytes'), urlHash: 'f'.repeat(64) } }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.sessionId).toBeTruthy();
    // 指纹不符的 evil 字节绝不入库(img-1 老图的 ingest 是正常行为)
    expect(
      cindyMediaMock.ingestCalls.some((c) => Buffer.from(c.buffer).equals(Buffer.from('evil-bytes'))),
    ).toBe(false);
  });

  it('cindy-media blob 已入账后导入失败:journal 回滚删除新会话名下引用行', async () => {
    dbMock.txError = new Error('db down');
    const filePath = await writeBundleFile(await buildBundle({ blob: { bytes: Buffer.from('rollback-bytes') } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toThrow();
    const blobCall = cindyMediaMock.ingestCalls.find((c) =>
      Buffer.from(c.buffer).equals(Buffer.from('rollback-bytes')),
    );
    expect(blobCall).toBeDefined();
    const grantedId = blobCall!.refs[0].refId;
    expect(cindyMediaMock.removeSessionRefsCalls).toEqual([grantedId]);
  });

  it('preserves staged media and transcripts when the final DB transaction loses its ACK', async () => {
    dbMock.txError = Object.assign(new Error('db worker transport closed'), {
      code: DB_TRANSPORT_OUTCOME_UNKNOWN,
    });
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;

    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: DB_TRANSPORT_OUTCOME_UNKNOWN });

    const importedRef = cindyMediaMock.ingestCalls[0]?.refs[0]?.refId;
    expect(importedRef).toEqual(expect.any(String));
    expect(cindyMediaMock.removeSessionRefsCalls).toEqual([]);
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    await expect(fsp.stat(path.join(projectsRoot, key, `${SID}.jsonl`))).resolves.toBeDefined();
    await expect(
      fsp.stat(path.join(sharedMediaRoot, importedRef as string, '2-doc.pdf')),
    ).resolves.toBeDefined();
  });

  it('does not project a committed import after its captured owner changes', async () => {
    let ownerCurrent = true;
    dbMock.afterTxResolve = () => {
      ownerCurrent = false;
    };
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const assertStillValid = () => {
      if (!ownerCurrent) {
        throw Object.assign(new Error('owner changed during import'), {
          code: 'PRECONDITION_FAILED',
        });
      }
    };

    await expect(
      rawCommitShareImport(
        {
          draftId: inspect.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
        },
        {
          dbClient: mockedDbClientModule.getDbClient(),
          assertStillValid,
          refCompensationScope: {
            journalDir: path.join(tmpRoot, 'ref-compensation'),
            ownerStorageKey: 'a'.repeat(20),
            assertStillValid,
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    expect(dbMock.txCalls).toHaveLength(1);
    expect(cindyMediaMock.removeSessionRefsCalls).toEqual([]);
    expect(legacyImageMock.removeSessionCalls).toEqual([]);
    expect(codexMock.removeCalls).toEqual([]);
    expect(worktreeMock.removeCalls).toEqual([]);
    const importedRef = cindyMediaMock.ingestCalls[0]?.refs[0]?.refId;
    expect(importedRef).toEqual(expect.any(String));
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    await expect(fsp.stat(path.join(projectsRoot, key, `${SID}.jsonl`))).resolves.toBeDefined();
    await expect(
      fsp.stat(path.join(sharedMediaRoot, importedRef as string, '2-doc.pdf')),
    ).resolves.toBeDefined();
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('encrypted flow: inspect → wrong password → unlock → commit', async () => {
    const filePath = await writeBundleFile(await buildBundle(), 'pw');
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(true);

    await expect(unlockShareDraft(inspect.draftId, 'nope')).rejects.toMatchObject({
      code: 'SHARE_PASSWORD_WRONG',
    });
    const preview = await unlockShareDraft(inspect.draftId, 'pw');
    expect(preview.messageCount).toBe(2);

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.sessionId).toBeTruthy();
  });

  it('codex import delegates to importSharedCodexThread with new cwd', async () => {
    const filePath = await writeBundleFile(await buildBundle({ agentKind: 'codex' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.fidelity).toBe('full');
    expect(codexMock.importCalls).toHaveLength(1);
    expect((codexMock.importCalls[0] as { newCwd: string }).newCwd).toBe(newWorkdir);
  });

  it('conflicts only on live db row with same resume id', async () => {
    dbMock.conflictRow = { id: 'existing-session' };
    const f1 = await writeBundleFile(await buildBundle());
    const i1 = await inspectShareFile(f1);
    if (i1.encrypted) return;
    await expect(
      commitShareImport({ draftId: i1.draftId, workingDir: newWorkdir, projectsRootOverride: projectsRoot }),
    ).rejects.toMatchObject({ code: 'SHARE_CONFLICT' });
    expect(dbMock.txCalls).toHaveLength(0);
  });

  it('overwrite: replaces existing live session inside the import transaction', async () => {
    dbMock.conflictRow = { id: 'existing-session', status: 'active' };
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      overwrite: true,
    });
    expect(result.sessionId).toBeTruthy();
    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as {
      replaceSessions?: Array<{ id: string; status: 'active' | 'archived' }>;
    };
    expect(txArgs.replaceSessions).toEqual([{ id: 'existing-session', status: 'active' }]);
    expect(closeSharedTaskForTask).toHaveBeenCalledExactlyOnceWith('existing-session', expect.objectContaining({ tx: expect.any(Function) }));
  });

  it('overwrite failure leaves replacement entirely to the failed transaction', async () => {
    dbMock.conflictRow = { id: 'existing-session', status: 'archived' };
    dbMock.txError = new Error('disk full');
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
        overwrite: true,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_IMPORT_FAILED' });
    // tx mock 在失败时不记录调用；编排层没有提前 patch/清理旧 session。
    expect(dbMock.txCalls).toHaveLength(0);
    expect(closeSharedTaskForTask).not.toHaveBeenCalled();
  });

  it('overwrite flag is a no-op when there is no conflict', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      overwrite: true,
    });
    expect(result.sessionId).toBeTruthy();
    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as { replaceSessions?: Array<{ id: string; status: string }> };
    expect(txArgs.replaceSessions).toBeUndefined();
    expect(closeSharedTaskForTask).not.toHaveBeenCalled();
  });

  it('reuses pre-existing transcript on disk without overwriting (deleted-session re-import)', async () => {
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    const jsonl = path.join(projectsRoot, key, `${SID}.jsonl`);
    await fsp.mkdir(path.join(projectsRoot, key), { recursive: true });
    await fsp.writeFile(jsonl, 'old\n');

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    // 复用不降档,盘上副本未被包内容覆盖
    expect(result.fidelity).toBe('full');
    expect(await fsp.readFile(jsonl, 'utf-8')).toBe('old\n');
    expect(dbMock.txCalls).toHaveLength(1);
  });

  it('rollback after transcript reuse keeps the pre-existing file', async () => {
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    const jsonl = path.join(projectsRoot, key, `${SID}.jsonl`);
    await fsp.mkdir(path.join(projectsRoot, key), { recursive: true });
    await fsp.writeFile(jsonl, 'old\n');
    dbMock.txError = new Error('disk full');

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_IMPORT_FAILED' });
    // journal 只登记真实写入的文件:复用的既有转录必须原样留存
    expect(await fsp.readFile(jsonl, 'utf-8')).toBe('old\n');
  });

  it('missing workingDir for project bundle is rejected before any write', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({ draftId: inspect.draftId, projectsRootOverride: projectsRoot }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: path.join(tmpRoot, 'no-such-dir'),
        projectsRootOverride: projectsRoot,
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(dbMock.txCalls).toHaveLength(0);
  });

  it('tx failure rolls back written transcripts and codex state', async () => {
    dbMock.txError = new Error('disk full');
    const filePath = await writeBundleFile(await buildBundle({ agentKind: 'codex' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_IMPORT_FAILED' });
    // codex 写入被逆序回滚
    expect(codexMock.removeCalls).toHaveLength(1);
  });

  it('tx failure rolls back a pre-existing codex thread state snapshot', async () => {
    dbMock.txError = new Error('disk full');
    codexMock.importResult = {
      rolloutPath: path.join(tmpRoot, 'existing-rollout.jsonl'),
      rolloutWritten: false,
      stateWritten: false,
      previousState: {
        dbPath: path.join(tmpRoot, 'state.sqlite'),
        values: {
          cwd: path.join(tmpRoot, 'old-workdir'),
          rollout_path: path.join(tmpRoot, 'existing-rollout.jsonl'),
        },
      },
      statePresent: true,
    };
    const filePath = await writeBundleFile(await buildBundle({ agentKind: 'codex' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;

    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_IMPORT_FAILED' });

    expect(codexMock.removeCalls).toEqual([
      {
        threadId: SID,
        written: codexMock.importResult,
      },
    ]);
  });

  it('rejects transcript sdkSessionId containing path traversal', async () => {
    const zip = new (await import('jszip')).default();
    const evilId = '../../evil';
    zip.file('session.json', JSON.stringify({ model: 'm' }));
    zip.file('messages.jsonl', JSON.stringify({ id: 'm1', clientId: 'c1', role: 'user', content: '"x"', createdAt: 1 }));
    zip.file(`transcripts/claude/evil.jsonl`, 'x\n');
    zip.file('media-map.json', JSON.stringify({ entries: [] }));
    zip.file('manifest.json', JSON.stringify({
      formatVersion: 1, minReaderVersion: 1, appVersion: '9', platform: 'darwin',
      exportedAt: '2026-07-04T00:00:00.000Z', agentKind: 'cc', title: 't', workspaceKind: 'project',
      originalWorkingDir: '/x', sdkSessionIds: [evilId], activeSdkSessionId: null,
      exportFidelity: 'full', counts: { messages: 1, media: 0 }, entries: [],
      transcripts: [{ sdkSessionId: evilId, path: 'transcripts/claude/evil.jsonl' }],
    }));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const filePath = await writeBundleFile(Buffer.from(bytes));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({ draftId: inspect.draftId, workingDir: newWorkdir, projectsRootOverride: projectsRoot }),
    ).rejects.toMatchObject({ code: 'SHARE_FILE_INVALID' });
    // 零写入:转码目录不应存在任何逃逸产物
    expect(fs.existsSync(path.join(projectsRoot, '..', 'evil.jsonl'))).toBe(false);
  });

  it('rejects crafted activeSdkSessionId before any codex write (P0 regression)', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({
        agentKind: 'codex',
        manifest: { activeSdkSessionId: '../../../../tmp/evil', sdkSessionIds: ['../../../../tmp/evil'] },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({ draftId: inspect.draftId, workingDir: newWorkdir, projectsRootOverride: projectsRoot }),
    ).rejects.toMatchObject({ code: 'SHARE_FILE_INVALID' });
    expect(codexMock.importCalls).toHaveLength(0);
    expect(dbMock.txCalls).toHaveLength(0);
  });

  it('image filename comes from validated url, crafted entry.filename cannot escape', async () => {
    const filePath = await writeBundleFile(await buildBundle({ imageFilenameOverride: '../../../evil.png' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    // 图片入总仓(不落盘 cc-agent),包内伪造的 filename 全程不参与
    // 任何路径拼接,无逃逸文件
    expect(cindyMediaMock.ingestCalls.some((c) => Buffer.from(c.buffer).equals(IMG1_BYTES))).toBe(true);
    expect(fs.existsSync(path.join(tmpRoot, 'cc-agent', 'images', result.sessionId, 'img-1.png'))).toBe(false);
    expect(fs.existsSync(path.join(tmpRoot, 'evil.png'))).toBe(false);
    expect(fs.existsSync(path.join(tmpRoot, 'cc-agent', 'evil.png'))).toBe(false);
  });

  it('rewrites images from multiple old session hosts (fork ancestor chain)', async () => {
    const secondUrl = 'xdt-image://ancestor-session/img-2.png';
    const filePath = await writeBundleFile(await buildBundle({ extraImage: secondUrl }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    const txArgs = dbMock.txCalls[0].args as { messages: Array<{ content: string }> };
    const content0 = txArgs.messages[0].content;
    // 多 host 的祖先链图片统一入总仓,逐 URL 重写为各自字节的指纹地址
    expect(content0).toContain(blobUrlOf(IMG1_BYTES));
    expect(content0).toContain(blobUrlOf(IMG2_BYTES));
    expect(content0).not.toContain('xdt-image://');
    expect(content0).not.toContain(OLD_SESSION_ID);
    expect(content0).not.toContain('ancestor-session');
    expect(result.sessionId).toBeTruthy();
  });

  it('cancel releases the draft', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    cancelShareDraft(inspect.draftId);
    await expect(
      commitShareImport({ draftId: inspect.draftId, workingDir: newWorkdir }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // ── 导入语义:会话配置用导入端草稿默认值,agent 跟随分享包 ──
  // 分享包 snapshot 塞满"导出方专属"的会话配置,断言它们一律不进导入行。
  const exporterSessionConfig = {
    model: 'exporter-custom-model',
    effort: 'xhigh',
    permissionMode: 'bypassPermissions',
    fastMode: true,
    planModeEnabled: true,
  };

  it('session config comes from importer draftPrefs, never from exporter snapshot', async () => {
    const filePath = await writeBundleFile(await buildBundle({ session: exporterSessionConfig }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      draftPrefs: {
        model: 'my-local-model',
        effort: 'medium',
        permissionMode: 'acceptEdits',
        planMode: false,
        fastMode: false,
        providerId: 'custom-provider-1',
      },
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(session.model).toBe('my-local-model');
    expect(session.effort).toBe('medium');
    expect(session.permissionMode).toBe('acceptEdits');
    expect(session.providerId).toBe('custom-provider-1');
    expect(session.fastMode).toBe(false);
    expect(session.planModeEnabled).toBe(false);
    // 历史事实仍照搬 snapshot
    expect(session.createdAt).toBe(1700000000000);
    expect(session.userSendAt).toBe(1700000000100);
  });

  it('missing draftPrefs falls back to the new-task default route, still ignoring snapshot', async () => {
    const filePath = await writeBundleFile(await buildBundle({ session: exporterSessionConfig }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(resolveNewTaskDefaultModelRoute).toHaveBeenCalledWith('claude-code');
    expect(session.model).toBe('claude-opus-5-5');
    expect(session.effort).toBe('high');
    expect(session.permissionMode).toBe('auto');
    expect(session.providerId).toBe('anthropic');
    expect(session.fastMode).toBe(false);
    expect(session.planModeEnabled).toBe(false);
  });

  it('codex bundle without draftPrefs falls back to the codex new-task default', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({
        agentKind: 'codex',
        session: { ...exporterSessionConfig, codexHistoryHasProductPrompt: true },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(session.model).toBe('gpt-6-astra');
    expect(session.providerId).toBe('openai');
    expect(session.codexHistoryHasProductPrompt).toBe(false);
  });

  it('pi bundle restores transcript and rewrites portable ids to the local absolute path', async () => {
    const filePath = await writeBundleFile(await buildBundle({ agentKind: 'pi' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      sharedMediaRootOverride: sharedMediaRoot,
      piSessionsRootOverride: piSessionsRoot,
    });

    const expectedSessionFile = path.join(piSessionsRoot, PI_SID);
    expect(result.fidelity).toBe('full');
    expect(await fsp.readFile(expectedSessionFile, 'utf8')).toBe('{"line":1}\n');
    const txArgs = dbMock.txCalls[0].args as {
      session: Record<string, unknown>;
      messages: Array<{ agentMeta: string | null }>;
    };
    expect(txArgs.session.sdkSessionId).toBe(expectedSessionFile);
    expect(txArgs.session.agentKind).toBe('pi');
    expect(JSON.parse(txArgs.messages[1].agentMeta ?? '{}').sdkSessionId).toBe(
      expectedSessionFile,
    );
    expect(codexMock.importCalls).toHaveLength(0);
    expect(dbMock.queryCalls[0].params).toEqual(['pi', expectedSessionFile]);
  });

  it('pi bundle without transcript imports as db-only without a fake resume path', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({ agentKind: 'pi', omitTranscript: true }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      sharedMediaRootOverride: sharedMediaRoot,
      piSessionsRootOverride: piSessionsRoot,
    });

    expect(result.fidelity).toBe('db-only');
    const txArgs = dbMock.txCalls[0].args as {
      session: Record<string, unknown>;
      messages: Array<{ agentMeta: string | null }>;
    };
    expect(txArgs.session.sdkSessionId).toBeNull();
    expect(JSON.parse(txArgs.messages[1].agentMeta ?? '{}').sdkSessionId).toBeUndefined();
    expect(dbMock.queryCalls).toHaveLength(0);
  });

  it('pi transcript write is rolled back when the DB transaction fails', async () => {
    dbMock.txError = new Error('disk full');
    const filePath = await writeBundleFile(await buildBundle({ agentKind: 'pi' }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        sharedMediaRootOverride: sharedMediaRoot,
        piSessionsRootOverride: piSessionsRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_IMPORT_FAILED' });
    expect(fs.existsSync(path.join(piSessionsRoot, PI_SID))).toBe(false);
  });

  // ── useWorktree:在 worktree 中创建(与 New Maker 草稿开 worktree 同语义) ──

  it('useWorktree: creates worktree, session workingDir/worktreePath point at it, transcripts keyed by it', async () => {
    const wtPath = path.join(tmpRoot, 'wt', 'imported-wt');
    await fsp.mkdir(wtPath, { recursive: true });
    worktreeMock.detect = {
      isGitRepo: true,
      isInsideWorktree: false,
      gitInstalled: true,
      repoRoot: newWorkdir,
      currentBranch: 'dev',
    };
    worktreeMock.createResult = { ok: true, meta: { path: wtPath } };

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      useWorktree: true,
    });

    expect(worktreeMock.createCalls).toHaveLength(1);
    expect(worktreeMock.createCalls[0]).toEqual({
      sessionId: result.sessionId,
      baseRepo: newWorkdir,
      name: 'imported-wt',
      sourceBranch: 'dev',
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(session.workingDir).toBe(wtPath);
    expect(session.worktreePath).toBe(wtPath);
    // 转录转码目录按最终 workingDir(worktree 路径)计算,resume 才能找到历史
    const key = wtPath.replace(/[^a-zA-Z0-9]/g, '-');
    expect(fs.existsSync(path.join(projectsRoot, key, `${SID}.jsonl`))).toBe(true);
    // 成功路径不回滚
    expect(worktreeMock.removeCalls).toHaveLength(0);
  });

  it('useWorktree: suggest-name failure leaves name empty for Main generation', async () => {
    const wtPath = path.join(tmpRoot, 'wt', 'generated-name');
    await fsp.mkdir(wtPath, { recursive: true });
    worktreeMock.detect = {
      isGitRepo: true,
      isInsideWorktree: false,
      gitInstalled: true,
      repoRoot: newWorkdir,
      currentBranch: 'dev',
    };
    worktreeMock.suggestedName = null;
    worktreeMock.createResult = { ok: true, meta: { path: wtPath } };

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      useWorktree: true,
    });

    expect(worktreeMock.createCalls[0]?.name).toBe('');
  });

  it('useWorktree: non-git directory rejects with SHARE_WORKTREE_NOT_GIT before any write', async () => {
    worktreeMock.detect = { isGitRepo: false, isInsideWorktree: false, gitInstalled: true };
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
        useWorktree: true,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_WORKTREE_NOT_GIT' });
    expect(worktreeMock.createCalls).toHaveLength(0);
    expect(dbMock.txCalls).toHaveLength(0);
  });

  it('useWorktree: worktree create failure aborts import with SHARE_WORKTREE_FAILED', async () => {
    worktreeMock.detect = {
      isGitRepo: true,
      isInsideWorktree: false,
      gitInstalled: true,
      repoRoot: newWorkdir,
      currentBranch: 'main',
    };
    worktreeMock.createResult = { ok: false, error: { kind: 'unknown', message: 'boom' } };
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
        useWorktree: true,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_WORKTREE_FAILED' });
    expect(dbMock.txCalls).toHaveLength(0);
    // 创建未成功,不应触发移除
    expect(worktreeMock.removeCalls).toHaveLength(0);
  });

  it('useWorktree: later tx failure rolls back the created worktree', async () => {
    const wtPath = path.join(tmpRoot, 'wt', 'rollback-wt');
    await fsp.mkdir(wtPath, { recursive: true });
    worktreeMock.detect = {
      isGitRepo: true,
      isInsideWorktree: false,
      gitInstalled: true,
      repoRoot: newWorkdir,
      currentBranch: 'main',
    };
    worktreeMock.createResult = { ok: true, meta: { path: wtPath } };
    dbMock.txError = Object.assign(new Error('tx boom'), { code: 'INTERNAL' });

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
        useWorktree: true,
      }),
    ).rejects.toBeTruthy();
    expect(worktreeMock.removeCalls).toHaveLength(1);
  });

  it('without useWorktree the session row keeps worktreePath null', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(session.worktreePath).toBeNull();
    expect(worktreeMock.createCalls).toHaveLength(0);
  });

  it('invalid draftPrefs enum values fall back to safe defaults', async () => {
    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      draftPrefs: { model: 'ok-model', effort: 'weird', permissionMode: 'weird' },
    });
    const session = (dbMock.txCalls[0].args as { session: Record<string, unknown> }).session;
    expect(session.model).toBe('ok-model');
    expect(session.effort).toBe('high');
    expect(session.permissionMode).toBe('auto');
  });

  interface OrcaTxArgs {
    session: Record<string, unknown>;
    messages: Array<{ content: string }>;
    orca?: {
      team: Record<string, unknown>;
      workers: Array<{
        record: Record<string, unknown>;
        session: Record<string, unknown>;
        messages: Array<{ content: string }>;
      }>;
    };
  }

  it('orca bundle: lead + codex Worker + team graph land in one tx, running→idle', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({ orcaWorker: { agentKind: 'codex', status: 'running' } }),
    );
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(false);
    if (inspect.encrypted) return;
    expect(inspect.preview.orcaWorkerCount).toBe(1);

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      draftPrefs: { model: 'lead-model', effort: 'high', permissionMode: 'ask' },
    });
    expect(result.orcaWorkers).toBe(1);
    expect(result.fidelity).toBe('full');

    // lead cc 转录照常落位
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    expect(fs.existsSync(path.join(projectsRoot, key, `${SID}.jsonl`))).toBe(true);
    // Worker codex thread 独立落位(threadId 是 Worker 自己的)
    const codexCall = codexMock.importCalls.find(
      (c) => (c as { threadId: string }).threadId === WORKER_SID,
    ) as { newCwd: string; title: string } | undefined;
    expect(codexCall).toBeDefined();
    expect(codexCall!.newCwd).toBe(newWorkdir);
    expect(codexCall!.title).toBe('Worker 1');

    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as OrcaTxArgs;
    expect(txArgs.session.orcaRole).toBe('lead');
    expect(txArgs.orca).toBeDefined();
    expect(txArgs.orca!.team.leadSessionId).toBe(txArgs.session.id);
    expect(txArgs.orca!.team.status).toBe('active');
    const worker = txArgs.orca!.workers[0];
    // running 归一 idle;role/label/focused 照搬
    expect(worker.record.status).toBe('idle');
    expect(worker.record.role).toBe('developer');
    expect(worker.record.label).toBe('dev-1');
    expect(worker.record.focused).toBe(true);
    expect(worker.record.sessionId).toBe(worker.session.id);
    expect(worker.record.teamId).toBe(txArgs.orca!.team.id);
    // Worker 行:orcaRole/permissionMode/agentKind/workdir;跨 vendor 不吃 lead 的
    // draft 模型,落 codex 内置兜底
    expect(worker.session.orcaRole).toBe('worker');
    expect(worker.session.permissionMode).toBe('auto');
    expect(worker.session.agentKind).toBe('codex');
    expect(worker.session.workingDir).toBe(newWorkdir);
    expect(worker.session.sdkSessionId).toBe(WORKER_SID);
    expect(worker.session.model).not.toBe('lead-model');
    expect(txArgs.session.model).toBe('lead-model');
    // Worker 消息同样过媒体 URL 重写(共享同一张图,重写到同一 blob 地址)
    expect(worker.messages[0].content).toContain(blobUrlOf(IMG1_BYTES));
    expect(worker.messages[0].content).not.toContain('xdt-image://');
  });

  it.each(['cc', 'codex'] as const)(
    'migrates %s workers with independent identities, directories and target model routes',
    async (agentKind) => {
      const workerDir = path.join(tmpRoot, `migrated-${agentKind}-worker`);
      await fsp.mkdir(workerDir, { recursive: true });
      const inspected = await inspectShareFile(
        await writeBundleFile(
          await buildBundle({
            agentKind: 'pi',
            orcaWorker: {
              agentKind,
              snapshot: {
                migrationSourceId: 'source-worker',
                status: 'archived',
                workspaceKind: 'project',
              },
            },
          }),
        ),
      );
      const result = await commitShareImport(
        {
          draftId: inspected.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
          piSessionsRootOverride: piSessionsRoot,
        },
        {
          sessionId: `migration-${agentKind}`,
          workingDir: newWorkdir,
          workers: [
            { sourceSessionId: 'source-worker', sessionId: 'target-worker', workingDir: workerDir },
          ],
          agentPrefs: {
            [agentKind]: {
              model: 'worker-model',
              providerId: 'worker-provider',
              effort: 'high',
              permissionMode: 'ask',
            },
          },
        },
      );
      expect(result.fidelity).toBe('full');
      const args = dbMock.txCalls[0].args as OrcaTxArgs;
      const worker = args.orca!.workers[0].session;
      expect(worker).toMatchObject({
        id: 'target-worker',
        workingDir: workerDir,
        status: 'archived',
        model: 'worker-model',
        providerId: 'worker-provider',
        permissionMode: agentKind === 'cc' ? 'default' : 'ask',
      });
      expect(worker.sdkSessionId).not.toBe(WORKER_SID);
      if (agentKind === 'cc')
        expect(
          fs.existsSync(
            path.join(
              projectsRoot,
              workerDir.replace(/[^a-zA-Z0-9]/g, '-'),
              `${worker.sdkSessionId}.jsonl`,
            ),
          ),
        ).toBe(true);
      else
        expect(codexMock.importCalls[0]).toMatchObject({
          threadId: worker.sdkSessionId,
          newCwd: workerDir,
        });
    },
  );

  it('orca bundle: worker resume id conflict → SHARE_CONFLICT; overwrite soft-deletes it', async () => {
    dbMock.conflictForResumeId = WORKER_SID;
    const filePath = await writeBundleFile(
      await buildBundle({ orcaWorker: { agentKind: 'codex' } }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_CONFLICT' });
    expect(dbMock.txCalls).toHaveLength(0);

    // 覆盖导入:命中的旧 Worker 会话 id 随整包事务原子替换
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      overwrite: true,
    });
    expect(result.orcaWorkers).toBe(1);
    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as OrcaTxArgs & {
      replaceSessions?: Array<{ id: string; status: string }>;
    };
    expect(txArgs.replaceSessions).toEqual([
      { id: 'existing-worker-session', status: 'active' },
    ]);
  });

  it('overwrite expands a conflicting Orca Worker to its complete previous graph', async () => {
    dbMock.conflictForResumeId = WORKER_SID;
    dbMock.conflictGraphRows = [
      { id: 'existing-lead', status: 'active' },
      { id: 'existing-worker-session', status: 'active' },
      { id: 'old-worker-archived', status: 'archived' },
    ];
    const filePath = await writeBundleFile(await buildBundle({ orcaWorker: { agentKind: 'codex' } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      overwrite: true,
    });

    expect(result.replacedSessions).toEqual([
      { id: 'existing-worker-session', status: 'active' },
      { id: 'existing-lead', status: 'active' },
      { id: 'old-worker-archived', status: 'archived' },
    ]);
    expect(
      dbMock.queryCalls.some(
        ({ sql, params }) =>
          sql.includes('JOIN orca_teams t ON t.id = w.team_id') &&
          sql.includes('WHERE w.session_id = ?') &&
          sql.includes('JOIN orca_teams t ON t.lead_session_id = l.id') &&
          params[0] === 'existing-worker-session' &&
          params[1] === 'existing-worker-session',
      ),
    ).toBe(true);
    const txArgs = dbMock.txCalls[0].args as {
      replaceSessions?: Array<{ id: string; status: string }>;
    };
    expect(txArgs.replaceSessions).toEqual(result.replacedSessions);
  });

  it('overwrite expands a conflicting Orca lead to its complete previous Worker graph', async () => {
    dbMock.conflictRow = { id: 'existing-lead', status: 'active' };
    dbMock.conflictGraphRows = [
      { id: 'old-worker-active', status: 'active' },
      { id: 'old-worker-archived', status: 'archived' },
    ];
    const filePath = await writeBundleFile(await buildBundle({ orcaWorker: { agentKind: 'codex' } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      overwrite: true,
    });

    expect(result.replacedSessions).toEqual([
      { id: 'existing-lead', status: 'active' },
      { id: 'old-worker-active', status: 'active' },
      { id: 'old-worker-archived', status: 'archived' },
    ]);
    const txArgs = dbMock.txCalls[0].args as {
      replaceSessions?: Array<{ id: string; status: string }>;
    };
    expect(txArgs.replaceSessions).toEqual(result.replacedSessions);
  });

  it('overwrite media cleanup removes every replaced session ref after commit', async () => {
    cindyMediaMock.removeSessionRefsIfDeletedCalls = [];

    await cleanupReplacedSessionMediaRefs([
      { id: 'old-lead' },
      { id: 'old-worker' },
    ], {} as never);

    expect(cindyMediaMock.removeSessionRefsIfDeletedCalls).toEqual([
      'old-lead',
      'old-worker',
    ]);
  });

  it('overwrite media cleanup isolates failures and continues with the remaining graph', async () => {
    cindyMediaMock.removeSessionRefsIfDeletedCalls = [];
    cindyMediaMock.removeSessionRefsErrorFor = 'old-lead';

    await expect(
      cleanupReplacedSessionMediaRefs([
        { id: 'old-lead' },
        { id: 'old-worker' },
      ], {} as never),
    ).resolves.toBeUndefined();

    expect(cindyMediaMock.removeSessionRefsIfDeletedCalls).toEqual([
      'old-lead',
      'old-worker',
    ]);
  });

  it('orca bundle: cc Worker transcripts land beside lead in the same re-sanitized dir', async () => {
    const filePath = await writeBundleFile(await buildBundle({ orcaWorker: { agentKind: 'cc', status: 'done' } }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.fidelity).toBe('full');
    const key = newWorkdir.replace(/[^a-zA-Z0-9]/g, '-');
    expect(fs.existsSync(path.join(projectsRoot, key, `${SID}.jsonl`))).toBe(true);
    expect(fs.existsSync(path.join(projectsRoot, key, `${WORKER_SID}.jsonl`))).toBe(true);
    const txArgs = dbMock.txCalls[0].args as OrcaTxArgs;
    expect(txArgs.orca!.workers[0].record.status).toBe('done');
  });

  // ── Meka 绑定:导出包只带身份,导入端在本机重新解析 ──

  const MEKA_SECTION = {
    projectId: 'saga2',
    // 「角色必须存在」的样本用共享默认角色：它**没有**磁盘清单文件，但每个项目都有一条播种出来的
    // `meka_roles` 行，而绑定校验只查该行（`mekaShareBinding.ts`），所以生产上必然存在。
    // 继续用「通用开发」会让这条用例通过、生产失败——播种会把它的行删掉。
    roleId: 'saga2-default-role',
    legacyRole: null,
    target: { channel: 'preview' },
    formal: {
      type: 'jira',
      link: 'https://jira.example/browse/ABC-1',
      ref: 'ABC-1',
      content: { title: 'Fix the bug' },
    },
  };

  /**
   * 该项目的共享默认角色在 `meka_roles` 里的**真实行**，完全由包内注册表派生：
   * `seedBuiltinMekaProjects` 写进 `meka_roles` 的就是
   * `BUILTIN_MEKA_PROJECTS[].roles`。注册表里查不到 ⇒ 返回 null，夹具随之**不再提供该行**，
   * 导入端会真的走成 `role-missing` 降级分支——这正是手写字面量夹具掩盖掉的行为
   * （角色被删/改名后，假夹具还在供应生产里不存在的角色行）。
   */
  function bundledDefaultRoleRow(projectId: string): {
    id: string;
    projectId: string;
    name: string;
    displayName: string;
  } | null {
    const id = mekaDefaultRoleId(projectId);
    const role = BUILTIN_MEKA_PROJECTS.find(
      (project) => project.id === projectId,
    )?.roles.find((candidate) => candidate.id === id);
    return role
      ? { id, projectId: role.projectId, name: role.name, displayName: role.displayName }
      : null;
  }

  function registerMekaProject(p4RootPath: string | null): void {
    mekaMock.p4RootPath = p4RootPath;
    mekaMock.projects.set('saga2', {
      id: 'saga2',
      name: 'SAGA2',
      displayName: 'SAGA2',
      path: 'saga2',
      additionalPaths: ['/ref/a', '/ref/a', '/ref/b'],
    });
    const defaultRole = bundledDefaultRoleRow('saga2');
    if (defaultRole) {
      mekaMock.roles.set(defaultRole.id, {
        projectId: defaultRole.projectId,
        name: defaultRole.name,
        displayName: defaultRole.displayName,
      });
    }
  }

  async function commitBundle(manifest: Record<string, unknown>, workingDir?: string) {
    const filePath = await writeBundleFile(await buildBundle({ manifest }));
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) throw new Error('bundle must be plain');
    const result = await commitShareImport({
      draftId: inspect.draftId,
      ...(workingDir ? { workingDir } : {}),
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    return { inspect, result };
  }

  // 本组所有 Meka 绑定用例的**角色行夹具**都从包内注册表派生（`bundledDefaultRoleRow`）。注册表
  // 收敛后只剩 1 个项目、每个项目恰好 1 条生成出来的 `<projectId>-default-role`（内置的
  // `combat-development` 等业务角色已移出随包）。这条守卫把该派生前提写死：一旦注册表被改空或
  // 改名，失败会直接落在夹具来源上，而不是伪装成下游的 `role-missing` 降级用例变红/变绿。
  it('derives the role fixture from a registry that still ships saga2 and its generated default role', () => {
    expect(BUILTIN_MEKA_PROJECTS.map((project) => project.id)).toEqual(['saga2']);
    expect(
      BUILTIN_MEKA_PROJECTS.flatMap((project) => project.roles.map((role) => role.id)),
    ).toEqual([mekaDefaultRoleId('saga2')]);
    expect(bundledDefaultRoleRow('saga2')).not.toBeNull();
  });

  it('meka bundle with a resolvable project+role imports a real meka session', async () => {
    const p4Root = path.join(tmpRoot, 'saga2-root');
    registerMekaProject(p4Root);

    const { inspect, result } = await commitBundle({ meka: MEKA_SECTION });
    expect(inspect.preview.meka).toEqual({
      present: true,
      status: 'bound',
      projectId: 'saga2',
      roleId: 'saga2-default-role',
      legacyRole: null,
      projectName: 'SAGA2',
      roleName: '默认角色',
      reason: 'none',
    });
    expect(result.notes).toContain('mekaBindingRestored');

    // 工作目录由本机项目(P4 根目录)解析,不再要求用户选目录。
    const expectedDir = normalizeWorkingDirForStorage(p4Root);
    const txArgs = dbMock.txCalls[0].args as {
      session: { workingDir: string; workspaceKind: string; extraDirs: string };
    };
    expect(txArgs.session.workingDir).toBe(expectedDir);
    // 事务内的 INSERT 直接写普通 'project'：2026-11-20 起 workspace_kind 只是展示分类，
    // 身份由绑定列承载；提交后的**单条 UPDATE** 成对写绑定，不写 kind。
    expect(txArgs.session.workspaceKind).toBe('project');

    expect(dbMock.execCalls).toHaveLength(1);
    const [bindingCall] = dbMock.execCalls;
    expect(bindingCall.sql).not.toContain('workspace_kind');
    expect(bindingCall.sql).toContain('meka_project_id = ?');
    expect(bindingCall.sql).toContain('meka_role_id = ?');
    expect(bindingCall.params).toEqual([
      'saga2',
      'saga2-default-role',
      JSON.stringify({ channel: 'preview' }),
      // extra_dirs 取本机项目的 additionalPaths(去重,顺序保持)
      JSON.stringify(['/ref/a', '/ref/b']),
      1,
      'jira',
      'https://jira.example/browse/ABC-1',
      'ABC-1',
      JSON.stringify({ title: 'Fix the bug' }),
      expect.any(Number),
      result.sessionId,
    ]);
  });

  it('meka bundle whose project is missing locally degrades and reports the loss', async () => {
    const { inspect, result } = await commitBundle({ meka: MEKA_SECTION }, newWorkdir);
    expect(inspect.preview.meka).toMatchObject({
      present: true,
      status: 'unavailable',
      reason: 'project-missing',
    });
    expect(result.notes).toContain('mekaProjectMissing');
    expect(result.notes).not.toContain('mekaBindingRestored');
    expect(dbMock.execCalls).toHaveLength(0);
    const txArgs = dbMock.txCalls[0].args as { session: { workspaceKind: string } };
    expect(txArgs.session.workspaceKind).toBe('project');
  });

  it('meka bundle whose role is missing locally degrades and reports the loss', async () => {
    // 这条是既有的**兼容边界**：角色在导入端不存在 ⇒ 降级为普通任务 + 明确 note，不半绑定。
    registerMekaProject(path.join(tmpRoot, 'saga2-root'));
    mekaMock.roles.clear();

    const { inspect, result } = await commitBundle({ meka: MEKA_SECTION }, newWorkdir);
    expect(inspect.preview.meka).toMatchObject({
      present: true,
      status: 'unavailable',
      reason: 'role-missing',
      projectName: 'SAGA2',
    });
    expect(result.notes).toContain('mekaRoleMissing');
    expect(dbMock.execCalls).toHaveLength(0);
  });

  it('meka role that belongs to another project is treated as missing', async () => {
    registerMekaProject(path.join(tmpRoot, 'saga2-root'));
    // id 仍从注册表派生（错配状态只能手写 projectId）；若角色被删/改名，这条夹具也不复存在。
    const defaultRole = bundledDefaultRoleRow('saga2')!;
    mekaMock.roles.set(defaultRole.id, {
      projectId: 'other-project',
      name: defaultRole.name,
      displayName: defaultRole.displayName,
    });

    const { inspect, result } = await commitBundle({ meka: MEKA_SECTION }, newWorkdir);
    expect(inspect.preview.meka.reason).toBe('role-missing');
    expect(result.notes).toContain('mekaRoleMissing');
  });

  it('meka bundle without a resolvable P4 root degrades instead of blocking the import', async () => {
    // 内置项目路径是 'saga2' 令牌:没有 P4 根目录就解析不出工作目录,但导入本身
    // 不该失败(降级成普通任务 + 明确提示)。
    registerMekaProject(null);
    const second = await commitBundle({ meka: MEKA_SECTION }, newWorkdir);
    expect(second.inspect.preview.meka).toMatchObject({
      present: true,
      status: 'unavailable',
      reason: 'workspace-unresolved',
      projectName: 'SAGA2',
      roleName: '默认角色',
    });
    expect(second.result.notes).toContain('mekaWorkspaceUnresolved');
    expect(dbMock.execCalls).toHaveLength(0);
  });

  it('legacy meka bundle (no project/role id) degrades with the legacy scope note', async () => {
    registerMekaProject(path.join(tmpRoot, 'saga2-root'));
    const { inspect, result } = await commitBundle(
      { meka: { projectId: 'saga2', roleId: null, legacyRole: 'planner', formal: null } },
      newWorkdir,
    );
    expect(inspect.preview.meka).toMatchObject({
      present: true,
      status: 'unavailable',
      reason: 'role-missing',
      legacyRole: 'planner',
    });
    expect(result.notes).toContain('mekaRoleMissing');

    // 完全没有 project/role id(0.0.11 之前的行)才是遗留口径。
    const legacy = await commitBundle(
      { meka: { projectId: null, roleId: null, legacyRole: 'planner', formal: null } },
      newWorkdir,
    );
    expect(legacy.inspect.preview.meka).toMatchObject({
      present: true,
      status: 'unavailable',
      reason: 'legacy-scope',
    });
    expect(legacy.result.notes).toContain('mekaLegacyScope');
  });

  it('meka binding write failure keeps the import but reports the loss', async () => {
    registerMekaProject(path.join(tmpRoot, 'saga2-root'));
    dbMock.execError = new Error('db down');

    const { result } = await commitBundle({ meka: MEKA_SECTION });
    expect(result.sessionId).toBeTruthy();
    expect(result.notes).toContain('mekaBindingFailed');
    expect(result.notes).not.toContain('mekaBindingRestored');
  });

  it('package without a meka section imports exactly as before', async () => {
    registerMekaProject(path.join(tmpRoot, 'saga2-root'));
    const { inspect, result } = await commitBundle({}, newWorkdir);
    expect(inspect.preview.meka).toEqual({
      present: false,
      status: 'unavailable',
      projectId: null,
      roleId: null,
      legacyRole: null,
      projectName: null,
      roleName: null,
      reason: 'none',
    });
    expect(dbMock.execCalls).toHaveLength(0);
    expect(result.notes).toEqual([]);
    const txArgs = dbMock.txCalls[0].args as {
      session: { workspaceKind: string; workingDir: string };
    };
    expect(txArgs.session.workspaceKind).toBe('project');
    expect(txArgs.session.workingDir).toBe(newWorkdir);
  });

  // ── 普通分享包（无 meka 段）× 本机路径隐式绑定 ──
  // 规则 §2：会话工作区精确等于本机已注册 Meka 项目目录时绑定该项目默认角色。
  // 普通分享包没有 Meka 段，但导入到该目录时必须在落库时补齐成对绑定，不能等首个 turn。

  it('binds an ordinary bundle when its working dir is a local Meka project', async () => {
    const resolver = vi.fn(async (input: WorkspaceBindingResolveInput) =>
      input.workingDir === newWorkdir
        ? { projectId: 'saga2', roleId: 'saga2-default-role', workspacePath: newWorkdir }
        : null,
    );
    setWorkspaceBindingResolver(resolver);
    try {
      const { result } = await commitBundle({}, newWorkdir);
      // 主进程在事务前按本地工作区解析；远端路径不参与（这里根本没有远端）。
      expect(resolver).toHaveBeenCalledWith(expect.objectContaining({
        workingDir: newWorkdir,
        projectDir: null,
        remoteHostId: null,
      }));
      expect(result.sessionId).toBeTruthy();
      // 包本身没有 Meka 身份，不产生「恢复 / 丢失」note。
      expect(result.notes.filter((note) => note.startsWith('meka'))).toEqual([]);
      const txArgs = dbMock.txCalls[0].args as {
        session: { workspaceKind: string; workingDir: string };
      };
      expect(txArgs.session.workspaceKind).toBe('project');
      // 落库后一条 UPDATE 成对写绑定 + 项目根（与 tx 里的普通 project kind 同一事务语义）。
      expect(dbMock.execCalls).toHaveLength(1);
      const [bindingCall] = dbMock.execCalls;
      expect(bindingCall.sql).toContain('meka_project_id = ?');
      expect(bindingCall.sql).toContain('meka_role_id = ?');
      expect(bindingCall.sql).toContain('project_dir = ?');
      expect(bindingCall.params).toEqual([
        'saga2',
        'saga2-default-role',
        newWorkdir,
        expect.any(Number),
        result.sessionId,
      ]);
    } finally {
      setWorkspaceBindingResolver(null);
    }
  });

  it('keeps the import ordinary when local Meka resolution fails', async () => {
    // 解析失败（项目注册表 / 设置暂时不可用）不能阻断导入；包没有承诺 Meka 身份，不提示。
    setWorkspaceBindingResolver(async () => {
      throw new Error('project registry unavailable');
    });
    try {
      const { result } = await commitBundle({}, newWorkdir);
      expect(result.sessionId).toBeTruthy();
      expect(dbMock.execCalls).toHaveLength(0);
      expect(result.notes.filter((note) => note.startsWith('meka'))).toEqual([]);
    } finally {
      setWorkspaceBindingResolver(null);
    }
  });

  it('keeps the import ordinary when the implicit binding UPDATE fails', async () => {
    setWorkspaceBindingResolver(async () => ({
      projectId: 'saga2',
      roleId: 'saga2-default-role',
      workspacePath: newWorkdir,
    }));
    dbMock.execError = new Error('db down');
    try {
      const { result } = await commitBundle({}, newWorkdir);
      // 事务已提交（历史可恢复），绑定写入失败只降级为普通任务，不反转导入、不提示。
      expect(result.sessionId).toBeTruthy();
      expect(dbMock.execCalls).toHaveLength(1);
      expect(result.notes.filter((note) => note.startsWith('meka'))).toEqual([]);
    } finally {
      setWorkspaceBindingResolver(null);
    }
  });

  it('does not add an implicit binding during a device handoff', async () => {
    // 交接身份由交接方决定（Meka 会话在迁移入口已被拒绝）；导入端不悄悄补新身份。
    setWorkspaceBindingResolver(async () => ({
      projectId: 'saga2',
      roleId: 'saga2-default-role',
      workspacePath: newWorkdir,
    }));
    try {
      const migrationId = '11111111-2222-4333-a444-555555555555';
      const filePath = await writeBundleFile(await buildBundle({}));
      const inspect = await inspectShareFile(filePath);
      if (inspect.encrypted) throw new Error('unexpected encrypted fixture');
      const result = await commitShareImport(
        {
          draftId: inspect.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
        },
        { sessionId: migrationId, workingDir: newWorkdir },
      );
      expect(result.sessionId).toBe(migrationId);
      expect(dbMock.execCalls).toHaveLength(0);
    } finally {
      setWorkspaceBindingResolver(null);
    }
  });

  it('round-trip: exporting a meka session and importing it preserves the binding', async () => {
    const p4Root = path.join(tmpRoot, 'saga2-roundtrip-root');
    registerMekaProject(p4Root);
    const exportWorkdir = path.join(tmpRoot, 'their-meka-proj');
    await fsp.mkdir(exportWorkdir, { recursive: true });
    // 导出端:一条 Meka 会话 + 一条消息(无媒体,聚焦绑定身份的往返)。
    dbMock.exportSessionRow = {
      id: 'exported-meka-session',
      title: 'Meka 任务',
      workingDir: exportWorkdir,
      workspaceKind: 'meka',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      permissionMode: 'ask',
      status: 'active',
      sdkSessionId: null,
      totalTokenUsage: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextWindow: 0,
      fastMode: 0,
      planModeEnabled: 0,
      agentKind: 'cc',
      orcaRole: null,
      remoteHostId: null,
      codexHistoryHasProductPrompt: null,
      clearedAt: null,
      userSendAt: 1700000000100,
      createdAt: 1700000000000,
      updatedAt: 1700000001000,
      mekaProjectId: 'saga2',
      mekaRoleId: 'saga2-default-role',
      mekaRole: null,
      mekaTargetJson: JSON.stringify({ channel: 'preview' }),
      isFormal: 1,
      formalType: 'jira',
      formalLink: 'https://jira.example/browse/ABC-1',
      formalRef: 'ABC-1',
      formalContentJson: JSON.stringify({ title: 'Fix the bug' }),
    };
    dbMock.exportMessageRows = [
      {
        id: 'm1',
        clientId: 'c1',
        role: 'user',
        content: '"开始吧"',
        toolUseId: null,
        agentMeta: null,
        agentKind: 'cc',
        createdAt: 1700000000100,
        rewindAt: null,
      },
    ];
    const target = path.join(tmpRoot, 'roundtrip-meka.xdtshare');
    const exported = await exportSessionShare({
      sessionId: 'exported-meka-session',
      targetPath: target,
    });
    expect(exported.status).toBe('ok');

    const inspect = await inspectShareFile(target);
    if (inspect.encrypted) throw new Error('bundle must be plain');
    expect(inspect.preview.meka).toMatchObject({
      present: true,
      status: 'bound',
      projectId: 'saga2',
      roleId: 'saga2-default-role',
    });
    const result = await commitShareImport({
      draftId: inspect.draftId,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.notes).toContain('mekaBindingRestored');
    const txArgs = dbMock.txCalls[0].args as { session: { workingDir: string } };
    expect(txArgs.session.workingDir).toBe(normalizeWorkingDirForStorage(p4Root));
    expect(dbMock.execCalls[0].params.slice(0, 3)).toEqual([
      'saga2',
      'saga2-default-role',
      JSON.stringify({ channel: 'preview' }),
    ]);
    expect(dbMock.execCalls[0].params[4]).toBe(1);
    expect(dbMock.execCalls[0].params[7]).toBe('ABC-1');
  });

  it('meka orca bundle: only the lead session is bound, Workers keep the plain kind', async () => {
    registerMekaProject(path.join(tmpRoot, 'saga2-orca-root'));
    const filePath = await writeBundleFile(
      await buildBundle({
        orcaWorker: { agentKind: 'codex' },
        manifest: { meka: MEKA_SECTION },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) throw new Error('bundle must be plain');
    const result = await commitShareImport({
      draftId: inspect.draftId,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.notes).toContain('mekaBindingRestored');
    const txArgs = dbMock.txCalls[0].args as {
      session: { id: string };
      orca?: { workers: Array<{ session: { workspaceKind: string } }> };
    };
    // 绑定只落在 lead 那一行(meka 段只描述 lead);Worker 保持粗粒度 kind,
    // 不会被写成缺角色的半绑定 Meka 会话。
    expect(dbMock.execCalls).toHaveLength(1);
    expect(dbMock.execCalls[0].params.at(-1)).toBe(txArgs.session.id);
    expect(txArgs.orca!.workers[0].session.workspaceKind).toBe('project');
  });

  it('orca bundle: unsafe worker sdkSessionId rejects the whole bundle', async () => {    const filePath = await writeBundleFile(
      await buildBundle({
        orcaWorker: { agentKind: 'cc' },
        manifest: {
          orca: {
            teamStatus: 'active',
            workers: [
              {
                index: 0,
                agentKind: 'cc',
                title: 'Worker 1',
                role: 'developer',
                label: 'dev-1',
                status: 'done',
                focused: false,
                sdkSessionIds: ['../../evil'],
                activeSdkSessionId: null,
                counts: { messages: 1 },
                transcripts: [{ sdkSessionId: '../../evil', path: 'orca/workers/0/transcripts/claude/x.jsonl' }],
              },
            ],
          },
        },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) return;
    await expect(
      commitShareImport({
        draftId: inspect.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      }),
    ).rejects.toMatchObject({ code: 'SHARE_FILE_INVALID' });
    expect(dbMock.txCalls).toHaveLength(0);
  });

  // ── 交叉点:meka 绑定 × 设备交接(runtimeScope.migration) ──
  // 这条组合是本轮同步新造出来的:meka 绑定的工作目录取**本机项目解析结果**,而交接
  // 提供 newId 与它自己的 workingDir。两条路径必须各取所长,且非 Meka 包不受影响。

  it('meka bundle under a device handoff keeps the local project dir and the ordinary kind', async () => {
    // 正例:交接的会话 id 必须留下,但工作目录必须是本机项目目录 —— `mekaResolvePlan`
    // 从 workingDir 推导项目参考路径与只读范围,把绑定会话指到交接目录会让注入静默降级。
    const p4Root = path.join(tmpRoot, 'saga2-handoff-root');
    registerMekaProject(p4Root);
    const handoffDir = path.join(tmpRoot, 'handoff-proj');
    await fsp.mkdir(handoffDir, { recursive: true });
    const migrationId = '11111111-2222-4333-a444-555555555555';

    const filePath = await writeBundleFile(
      await buildBundle({ manifest: { meka: MEKA_SECTION } }),
    );
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) throw new Error('bundle must be plain');
    const result = await commitShareImport(
      {
        draftId: inspect.draftId,
        // 交接方与用户在两条线索上都指向 handoffDir:一旦 mekaBound 优先级失效,
        // 下面看到的就会是 handoffDir 而不是项目目录。
        workingDir: handoffDir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      },
      { sessionId: migrationId, workingDir: handoffDir },
    );

    expect(result.fidelity).toBe('full');
    expect(result.sessionId).toBe(migrationId);
    expect(result.notes).toContain('mekaBindingRestored');
    const args = dbMock.txCalls.find((call) => call.name === 'session.importShare')!.args as {
      session: { id: string; workspaceKind: string; workingDir: string };
    };
    expect(args.session.id).toBe(migrationId);
    expect(args.session.workingDir).toBe(normalizeWorkingDirForStorage(p4Root));
    expect(args.session.workingDir).not.toBe(handoffDir);
    // 事务里的 INSERT 就是最终普通种类 'project';绑定由提交后的单条 UPDATE 成对落地，
    // 不再写 workspace_kind（新口径不产生第三态，旧行读取侧仍兼容）。
    expect(args.session.workspaceKind).toBe('project');
    expect(dbMock.execCalls).toHaveLength(1);
    expect(dbMock.execCalls[0].sql).not.toContain('workspace_kind');
    expect(dbMock.execCalls[0].sql).toContain('meka_project_id = ?');
    expect(dbMock.execCalls[0].sql).toContain('meka_role_id = ?');
    expect(dbMock.execCalls[0].params.slice(0, 2)).toEqual(['saga2', 'saga2-default-role']);
    // 绑定 UPDATE 打在**交接给的那个 session id** 上,而不是另外新生成的 id。
    expect(dbMock.execCalls[0].params.at(-1)).toBe(migrationId);
  });

  it('a plain bundle under a device handoff still lands on the handoff working dir', async () => {
    // 反例:没有 meka 段的包不吃上述优先级,普通迁移行为与上游一致。
    registerMekaProject(path.join(tmpRoot, 'saga2-handoff-root'));
    const handoffDir = path.join(tmpRoot, 'handoff-plain-proj');
    await fsp.mkdir(handoffDir, { recursive: true });
    const migrationId = '22222222-3333-4444-a555-666666666666';

    const filePath = await writeBundleFile(await buildBundle());
    const inspect = await inspectShareFile(filePath);
    if (inspect.encrypted) throw new Error('bundle must be plain');
    const result = await commitShareImport(
      {
        draftId: inspect.draftId,
        workingDir: handoffDir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      },
      { sessionId: migrationId, workingDir: handoffDir },
    );

    expect(result.fidelity).toBe('full');
    expect(result.sessionId).toBe(migrationId);
    // 非 Meka 包连 DB 都不碰:`resolveShareMekaBinding` 的延迟 getDbClient 不触发。
    expect(result.notes.filter((note) => note.startsWith('meka'))).toEqual([]);
    expect(dbMock.execCalls).toHaveLength(0);
    const args = dbMock.txCalls.find((call) => call.name === 'session.importShare')!.args as {
      session: { id: string; workspaceKind: string; workingDir: string };
    };
    expect(args.session.id).toBe(migrationId);
    expect(args.session.workingDir).toBe(handoffDir);
    expect(args.session.workspaceKind).toBe('project');
  });

  it('imports a plain ACP v3 bundle preserving plugin config and writing a hidden context_rebuild handoff', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({
        agentKind: 'acp',
        providerId: 'acp-plugin:demo:codex',
        session: {
          model: 'acp-custom-model',
          effort: 'medium',
          providerId: 'acp-plugin:demo:codex',
        },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(false);
    if (inspect.encrypted) return;
    expect(inspect.preview).toMatchObject({
      agentKind: 'acp',
      providerId: 'acp-plugin:demo:codex',
      fidelity: 'db-only',
    });

    // Built-in draftPrefs must NOT overwrite ACP providerId/model/effort/fastMode.
    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
      draftPrefs: {
        model: 'claude-sonnet-4-6',
        providerId: 'anthropic',
        effort: 'max',
        fastMode: true,
        planMode: true,
      },
    });
    expect(result.fidelity).toBe('db-only');
    expect(dbMock.txCalls).toHaveLength(1);
    const txArgs = dbMock.txCalls[0].args as {
      session: Record<string, unknown>;
      messages: Array<{ role: string; content: string; createdAt: number; rewindAt: number | null; agentKind: string | null }>;
    };
    expect(txArgs.session).toMatchObject({
      agentKind: 'acp',
      providerId: 'acp-plugin:demo:codex',
      model: 'acp-custom-model',
      effort: 'medium',
      fastMode: false,
      planModeEnabled: false,
      sdkSessionId: null,
      codexHistoryHasProductPrompt: null,
    });
    const handoffRow = txArgs.messages.find((m) => m.role === 'context_rebuild');
    expect(handoffRow).toBeDefined();
    expect(handoffRow!.rewindAt).toBe(handoffRow!.createdAt);
    expect(handoffRow!.agentKind).toBe('acp');
    const payload = JSON.parse(handoffRow!.content) as {
      consumed: boolean;
      reason: string;
      sourceAgentKind: string;
      sourceProviderId: string;
      handoff: string;
    };
    expect(payload).toMatchObject({
      consumed: false,
      reason: 'native-session-recovery',
      sourceAgentKind: 'acp',
      sourceProviderId: 'acp-plugin:demo:codex',
    });
    expect(payload.handoff).toContain('ok');
  });

  it('imports an Orca v3 bundle with CC lead and ACP worker, writing handoff only for the ACP worker', async () => {
    const filePath = await writeBundleFile(
      await buildBundle({
        agentKind: 'cc',
        orcaWorker: {
          agentKind: 'acp',
          providerId: 'acp-plugin:demo:worker',
          status: 'running',
          snapshot: {
            model: 'acp-w-model',
            effort: 'low',
            providerId: 'acp-plugin:demo:worker',
          },
        },
      }),
    );
    const inspect = await inspectShareFile(filePath);
    expect(inspect.encrypted).toBe(false);
    if (inspect.encrypted) return;
    expect(inspect.preview).toMatchObject({
      agentKind: 'cc',
      fidelity: 'partial',
      orcaWorkerCount: 1,
      hasAcpWorker: true,
    });

    const result = await commitShareImport({
      draftId: inspect.draftId,
      workingDir: newWorkdir,
      projectsRootOverride: projectsRoot,
      sharedMediaRootOverride: sharedMediaRoot,
    });
    expect(result.fidelity).toBe('partial');
    expect(result.orcaWorkers).toBe(1);
    const txArgs = dbMock.txCalls[0].args as {
      session: Record<string, unknown>;
      messages: Array<{ role: string }>;
      orca?: {
        workers: Array<{
          record: Record<string, unknown>;
          session: Record<string, unknown>;
          messages: Array<{ role: string; rewindAt: number | null; content: string }>;
        }>;
      };
    };
    expect(txArgs.messages.some((m) => m.role === 'context_rebuild')).toBe(false);
    const worker = txArgs.orca!.workers[0];
    expect(worker.record.status).toBe('idle');
    expect(worker.session).toMatchObject({
      agentKind: 'acp',
      providerId: 'acp-plugin:demo:worker',
      model: 'acp-w-model',
      effort: 'low',
      fastMode: false,
      sdkSessionId: null,
    });
    const workerHandoff = worker.messages.find((m) => m.role === 'context_rebuild');
    expect(workerHandoff).toBeDefined();
    expect(workerHandoff!.rewindAt).not.toBeNull();
    expect(JSON.parse(workerHandoff!.content)).toMatchObject({
      consumed: false,
      sourceAgentKind: 'acp',
      sourceProviderId: 'acp-plugin:demo:worker',
    });
  });

  it('migration import accepts ACP lead (db-only) and CC+ACP team (partial) while rejecting missing CC transcripts or unavailable ACP plugins', async () => {
    const acpFile = await writeBundleFile(
      await buildBundle({
        agentKind: 'acp',
        providerId: 'acp-plugin:demo:lead~ab12cd34',
        session: { providerId: 'acp-plugin:demo:lead~ab12cd34' },
      }),
    );
    const acpInspect = await inspectShareFile(acpFile);
    if (acpInspect.encrypted) return;
    // Target missing required ACP plugin must fail with MIGRATION_TARGET_MODEL_UNAVAILABLE.
    await expect(
      commitShareImport(
        {
          draftId: acpInspect.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
        },
        {
          sessionId: 'migrated-acp-missing',
          workingDir: newWorkdir,
          agentPrefs: { acp: { permissionMode: 'ask', planMode: false, fastMode: false } },
          availableAcpProviders: new Set(['acp-plugin:other:engine']),
        },
      ),
    ).rejects.toMatchObject({ message: 'MIGRATION_TARGET_MODEL_UNAVAILABLE' });

    // Target with the canonical plugin succeeds and strips machine-local ~suffix.
    const acpInspect2 = await inspectShareFile(acpFile);
    if (acpInspect2.encrypted) return;
    const acpRes = await commitShareImport(
      {
        draftId: acpInspect2.draftId,
        workingDir: newWorkdir,
        projectsRootOverride: projectsRoot,
        sharedMediaRootOverride: sharedMediaRoot,
      },
      {
        sessionId: 'migrated-acp-1',
        workingDir: newWorkdir,
        agentPrefs: { acp: { permissionMode: 'ask', planMode: false, fastMode: false } },
        availableAcpProviders: new Set(['acp-plugin:demo:lead']),
      },
    );
    expect(acpRes.fidelity).toBe('db-only');
    expect((dbMock.txCalls[0].args as { session: Record<string, unknown> }).session.providerId).toBe(
      'acp-plugin:demo:lead',
    );

    // Orca team with ACP worker whose plugin is missing on target must be rejected before commit.
    const missingWorkerPluginFile = await writeBundleFile(
      await buildBundle({
        agentKind: 'cc',
        orcaWorker: {
          agentKind: 'acp',
          providerId: 'acp-plugin:demo:worker',
          snapshot: { migrationSourceId: 'source-acp-w', workspaceKind: 'project' },
        },
        manifest: { exportFidelity: 'partial' },
      }),
    );
    const missingWorkerInspect = await inspectShareFile(missingWorkerPluginFile);
    if (missingWorkerInspect.encrypted) return;
    expect(missingWorkerInspect.preview.acpWorkerProviderIds).toEqual(['acp-plugin:demo:worker']);
    await expect(
      commitShareImport(
        {
          draftId: missingWorkerInspect.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
        },
        {
          sessionId: 'migrated-missing-worker-plugin',
          workingDir: newWorkdir,
          workers: [
            { sourceSessionId: 'source-acp-w', sessionId: 'target-acp-w', workingDir: newWorkdir },
          ],
          agentPrefs: {
            cc: { model: 'm', providerId: 'p', permissionMode: 'default' },
            acp: { permissionMode: 'ask', planMode: false, fastMode: false },
          },
          availableAcpProviders: new Set(['acp-plugin:demo:lead']),
        },
      ),
    ).rejects.toMatchObject({ message: 'MIGRATION_TARGET_MODEL_UNAVAILABLE' });

    const brokenTeamFile = await writeBundleFile(
      await buildBundle({
        agentKind: 'cc',
        omitTranscript: true,
        orcaWorker: {
          agentKind: 'acp',
          snapshot: { migrationSourceId: 'source-acp-w', workspaceKind: 'project' },
        },
        manifest: { exportFidelity: 'partial' },
      }),
    );
    const brokenInspect = await inspectShareFile(brokenTeamFile);
    if (brokenInspect.encrypted) return;
    await expect(
      commitShareImport(
        {
          draftId: brokenInspect.draftId,
          workingDir: newWorkdir,
          projectsRootOverride: projectsRoot,
          sharedMediaRootOverride: sharedMediaRoot,
        },
        {
          sessionId: 'migrated-broken-team',
          workingDir: newWorkdir,
          workers: [
            { sourceSessionId: 'source-acp-w', sessionId: 'target-acp-w', workingDir: newWorkdir },
          ],
          agentPrefs: {
            cc: { model: 'm', providerId: 'p', permissionMode: 'default' },
            acp: { permissionMode: 'ask', planMode: false, fastMode: false },
          },
          availableAcpProviders: new Set(['acp-plugin:demo:worker']),
        },
      ),
    ).rejects.toMatchObject({ message: 'MIGRATION_INCOMPLETE_CONTEXT' });
  });
});
