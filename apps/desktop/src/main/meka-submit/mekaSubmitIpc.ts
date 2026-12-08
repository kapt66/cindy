import { z } from 'zod';
import type { IpcMainInvokeEvent, BrowserWindow } from 'electron';
import { throwIpcError } from '../utils/ipcValidate.js';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import { isMekaHostSubmitRelativePath, isMekaHostSubmitRunId, isMekaJiraKey, MEKA_HOST_SUBMIT_ACTION_CHANNEL,
  MEKA_HOST_SUBMIT_GET_CHANNEL, MEKA_HOST_SUBMIT_LOG_EVENT, MEKA_HOST_SUBMIT_OPEN_CHANNEL,
  MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, MEKA_HOST_SUBMIT_UPDATED_EVENT,
  projectMekaHostSubmitRunForRemote,
  type MekaHostSubmitReceiptsInput, type MekaHostSubmitReceiptsResult } from '../../shared/mekaHostSubmit.js';
import type { DataOwnerPushStamp } from '../../shared/dataOwnerPush.js';
import type { MekaHostSubmitService } from './mekaSubmitEngine.js';

const mekaId = z.string().refine(isMekaHostSubmitRunId);
const mekaRevision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const mekaOwner = { ownerGeneration: mekaRevision.positive() };
const mekaJira = z.string().refine(isMekaJiraKey);
const mekaText = (max: number) => z.string().max(max).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const mekaSummary = { summary: mekaText(3600), brief: mekaText(1000).optional() };
const mekaAnalysis = z.object({
  headline: mekaText(300), note: mekaText(1200), hints: z.array(mekaText(300)).max(24), basis: mekaText(300).optional(),
}).strict();
const mekaGet = z.object({ sessionId: mekaId, runId: mekaId.optional(), ...mekaOwner }).strict();
const mekaReceipts: z.ZodType<MekaHostSubmitReceiptsInput> = z.object({ sessionId: mekaId, ...mekaOwner }).strict();
const mekaRemoteRead = z.union([
  z.object({ op: z.literal('get'), sessionId: mekaId, runId: mekaId.optional() }).strict(),
  z.object({ op: z.literal('receipts'), sessionId: mekaId }).strict(),
]);
const mekaOpen = z.object({
  sessionId: mekaId, jiraKey: mekaJira.optional(), hint: mekaText(2000).optional(), ...mekaSummary,
  summary: mekaSummary.summary.optional(), analysis: mekaAnalysis.optional(), ownerGeneration: mekaOwner.ownerGeneration.optional(),
}).strict();
const mekaAction = z.object({
  sessionId: mekaId, runId: mekaId, revision: mekaRevision, ...mekaOwner,
  action: z.union([
    z.object({ type: z.literal('select_ticket'), jiraKey: mekaJira }).strict(),
    z.object({ type: z.literal('set_scope'), targetKey: mekaText(512).min(1),
      selectedPaths: z.array(z.string().refine(isMekaHostSubmitRelativePath)).max(128) }).strict(),
    z.object({ type: z.literal('skip_target'), targetKey: mekaText(512).min(1), skipped: z.boolean() }).strict(),
    z.object({ type: z.literal('select_review'), targetKey: mekaText(512).min(1), mode: z.literal('create') }).strict(),
    z.object({ type: z.literal('select_review'), targetKey: mekaText(512).min(1), mode: z.literal('append'),
      artifactId: mekaText(200).min(1) }).strict(),
    z.object({ type: z.literal('select_reviewers'), emails: z.array(z.string().max(200).email()).max(20) }).strict(),
    z.object({ type: z.literal('set_git_type'), gitType: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/) }).strict(),
    z.object({ type: z.literal('set_summary'), ...mekaSummary }).strict(),
    z.object({ type: z.literal('set_drilldown'), drilldown: z.enum(['none', 'ticket', 'scope', 'review', 'reviewers', 'summary']) }).strict(),
    z.object({ type: z.enum(['refresh_facts', 'request_agent_assist', 'confirm_execute', 'retry_failed',
      'recheck_dependency', 'verify_remote', 'cancel']) }).strict(),
  ]),
}).strict();

export interface MekaSubmitIpcPorts {
  handle(channel: string, handler: (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>): void;
  trusted(event: IpcMainInvokeEvent): boolean;
  ownerStamp(): DataOwnerPushStamp;
  isCurrent(stamp: DataOwnerPushStamp): boolean;
  windows(): readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[];
  broadcastRemote?(channel: string, payload: unknown): void;
  service: Pick<MekaHostSubmitService, 'getSessionSnapshot' | 'listReceiptsForSession' | 'openRun' | 'updateDraft' | 'subscribe'>;
}

export function registerMekaSubmitIpcHandlers(ports: MekaSubmitIpcPorts) {
  function mekaHandle<T extends { ownerGeneration?: number }>(channel: string, schema: z.ZodType<T>,
    execute: (value: T) => Promise<unknown>,
    onError?: (error: unknown) => unknown,
  ) {
    const invoke = async (event: IpcMainInvokeEvent, input: unknown) => {
      if (!ports.trusted(event)) throwIpcError('PERMISSION_DENIED', '提交操作仅供 Cindy 主窗口使用');
      const stamp = ports.ownerStamp();
      const parsed = schema.safeParse(input);
      if (!parsed.success) throwIpcError('INVALID_PARAMS', '提交请求参数无效');
      if (!ports.isCurrent(stamp) || (parsed.data.ownerGeneration !== undefined && parsed.data.ownerGeneration !== stamp.ownerGeneration)) {
        throwIpcError('PERMISSION_DENIED', '提交账号已变化');
      }
      const response = await execute(parsed.data).catch(() => throwIpcError('INTERNAL', '提交请求无法完成'));
      if (!ports.isCurrent(stamp)) throwIpcError('PERMISSION_DENIED', '提交账号已变化');
      return response;
    };
    ports.handle(channel, onError ? (event, input) => invoke(event, input).catch(onError) : invoke);
  }
  mekaHandle(MEKA_HOST_SUBMIT_GET_CHANNEL, mekaGet, value => ports.service.getSessionSnapshot(value.sessionId, value.runId));
  mekaHandle(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, mekaReceipts,
    async ({ sessionId }): Promise<MekaHostSubmitReceiptsResult> => ({
      ok: true, receipts: await ports.service.listReceiptsForSession(sessionId),
    }),
    (reason): MekaHostSubmitReceiptsResult => {
      const { code, message } = isIpcError(reason) ? reason : createIpcError('INTERNAL', '提交请求无法完成');
      return { ok: false, error: { code, message } };
    });
  mekaHandle(MEKA_HOST_SUBMIT_OPEN_CHANNEL, mekaOpen, ({ sessionId, ownerGeneration: _owner, ...hints }) => ports.service.openRun(sessionId, hints));
  mekaHandle(MEKA_HOST_SUBMIT_ACTION_CHANNEL, mekaAction, ({ sessionId, runId, revision, action }) =>
    ports.service.updateDraft({ runId, revision, action }, sessionId));
  // Read-only channel invoked by device-link dispatch via invoke-registry's synthetic event
  // (sender === undefined, frameId === -1). Local untrusted frames are rejected fail-closed.
  ports.handle(MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, async (event, input) => {
    const isSyntheticRemoteInvoke = Boolean(event) && event.sender === undefined && event.frameId === -1;
    if (!isSyntheticRemoteInvoke && !ports.trusted(event)) {
      throwIpcError('PERMISSION_DENIED', '提交只读视图仅限授权设备或 Cindy 主窗口访问');
    }
    const stamp = ports.ownerStamp();
    const parsed = mekaRemoteRead.safeParse(input);
    if (!parsed.success) throwIpcError('INVALID_PARAMS', '提交请求参数无效');
    if (!ports.isCurrent(stamp)) throwIpcError('PERMISSION_DENIED', '提交账号已变化');
    const response = parsed.data.op === 'get'
      ? await ports.service.getSessionSnapshot(parsed.data.sessionId, parsed.data.runId)
        .then(result => result.ok && result.run
          ? { ...result, run: projectMekaHostSubmitRunForRemote(result.run) }
          : result)
        .catch(() => throwIpcError('INTERNAL', '提交请求无法完成'))
      : await ports.service.listReceiptsForSession(parsed.data.sessionId)
        .then((receipts): MekaHostSubmitReceiptsResult => ({
          ok: true,
          receipts: receipts.map(projectMekaHostSubmitRunForRemote),
        }))
        .catch(() => throwIpcError('INTERNAL', '提交请求无法完成'));
    if (!ports.isCurrent(stamp)) throwIpcError('PERMISSION_DENIED', '提交账号已变化');
    return response;
  });
  return ports.service.subscribe(({ type, payload }) => {
    const stamp = ports.ownerStamp();
    if (!ports.isCurrent(stamp)) return;
    const channel = type === 'updated' ? MEKA_HOST_SUBMIT_UPDATED_EVENT : MEKA_HOST_SUBMIT_LOG_EVENT;
    for (const win of ports.windows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        try { win.webContents.send(channel, { ...payload, ownerStamp: stamp }); } catch { /* window closed */ }
      }
    }
    if (ports.broadcastRemote) {
      const remotePayload = type === 'updated'
        ? { sessionId: payload.run.sessionId, run: projectMekaHostSubmitRunForRemote(payload.run) }
        : payload;
      ports.broadcastRemote(channel, remotePayload);
    }
  });
}
