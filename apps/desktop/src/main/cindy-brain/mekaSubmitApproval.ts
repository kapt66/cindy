import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { GhostExecutorCallRequest } from './ghostExecutorSlot.js';

type MekaTarget = { instanceId: string; receipt: string };
type MekaEntry = GhostExecutorCallRequest & MekaTarget & { targetId: string };
type MekaAction = {
  callId: string;
  actionId: string;
  runId: string;
  ghostId: string;
  sessionId: string;
  isCurrent(): boolean;
};
type MekaBatch = {
  action: MekaAction;
  runId: string;
  revision: string;
  entries: MekaEntry[];
  next: number;
  expiresAt: number;
  pending: boolean;
};

export type MekaExecutorBinding = {
  entry: MekaEntry;
  sessionId: string;
  isCurrent(): boolean;
  used: boolean;
  callId?: string;
};

const mekaExecutorScope = new AsyncLocalStorage<MekaExecutorBinding>();
const mekaExecutorCalls = new Map<string, MekaExecutorBinding>();

export function runMekaApprovedExecutor<Result>(binding: MekaExecutorBinding, run: () => Promise<Result>): Promise<Result> {
  return mekaExecutorScope.run(binding, async () => {
    try {
      return await run();
    } finally {
      if (binding.callId) mekaExecutorCalls.delete(binding.callId);
    }
  });
}

export function bindMekaExecutorDispatch(
  callId: string, instanceId: string, sessionId: string | undefined, tool: string, args: Record<string, unknown>,
  isPending: () => boolean, signal?: AbortSignal,
): boolean {
  const binding = mekaExecutorScope.getStore();
  if (!binding) return true;
  if (binding.callId || signal?.aborted || !binding.isCurrent() || binding.entry.instanceId !== instanceId ||
    binding.sessionId !== sessionId || binding.entry.tool !== tool || !isDeepStrictEqual(binding.entry.args, args)) return false;
  binding.callId = callId;
  const isCurrent = binding.isCurrent;
  binding.isCurrent = () => isPending() && !signal?.aborted && isCurrent();
  mekaExecutorCalls.set(callId, binding);
  return true;
}

export function takeMekaExecutorConfirmation(ghostId: string, callId: unknown): boolean | undefined {
  const binding = typeof callId === 'string' ? mekaExecutorCalls.get(callId) : undefined;
  if (!binding || binding.entry.instanceId !== ghostId) return undefined;
  if (binding.used || !binding.isCurrent()) return false;
  binding.used = true;
  return true;
}

export function isMekaExecutorDispatch(callId: string): boolean {
  return mekaExecutorCalls.has(callId);
}

function mekaObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mekaText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function mekaPaths(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((part) => mekaText(part) &&
    !/[*?\[\]#@%]|\.\.\./u.test(part) && !/(^|[/\\])\.\.?([/\\]|$)/u.test(part) && !part.startsWith(':')) &&
    new Set(value).size === value.length;
}

/** 批准展示与执行使用同一份参数：未知键一律拒绝，避免「弹窗没显示但执行时带上」。 */
function mekaOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** 提交信息允许换行，但不允许控制字符/双向覆盖字符；展示时截断。 */
function mekaMessage(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4_000 && value === value.trim() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function mekaPlanMessage(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').slice(0, 240) : '';
}

function mekaPlanLine({ ghostId, tool, args }: GhostExecutorCallRequest): string | null {
  if (ghostId === 'meka-p4' && tool === 'p4_submit' && args.mode === 'review' && mekaPaths(args.files) &&
    mekaOnlyKeys(args, ['mode', 'files', 'changelist', 'expectedReviewId', 'message']) &&
    (args.changelist === undefined || Number.isSafeInteger(args.changelist)) &&
    (args.expectedReviewId === undefined || Number.isSafeInteger(args.expectedReviewId)) &&
    (args.message === undefined || mekaMessage(args.message))) {
    return ['P4 当前配置工作区', args.changelist ? '来源 CL ' + args.changelist : '所选文件对应的 CL',
      args.expectedReviewId ? '追加到 Review #' + args.expectedReviewId : '新建 Code Review',
      '文件：' + JSON.stringify(args.files),
      ...(args.message === undefined ? [] : ['提交信息：' + mekaPlanMessage(args.message)])].join('；');
  }
  const git = args.args;
  if (ghostId !== 'mcpr-project-manager' || tool !== 'call_tool' || args.name !== 'git_submit' ||
    !mekaObject(git) ||
    !mekaOnlyKeys(git, ['instanceId', 'message', 'paths', 'submodulePath', 'submoduleTargetBranch', 'branch', 'type',
      'expectedMergeRequestUrl']) ||
    !mekaText(git.instanceId) || !mekaPaths(git.paths) ||
    (git.message !== undefined && !mekaMessage(git.message)) ||
    git.refreshSubmodules !== undefined || git.refreshSubmodulePaths !== undefined ||
    !['submodulePath', 'submoduleTargetBranch', 'branch', 'type', 'expectedMergeRequestUrl']
      .every((key) => git[key] === undefined || mekaText(git[key]))) return null;
  return ['Git 实例 ' + JSON.stringify(git.instanceId), git.submodulePath ? JSON.stringify(git.submodulePath) : '主仓',
    git.expectedMergeRequestUrl ? '追加到 ' + JSON.stringify(git.expectedMergeRequestUrl) : '创建 MR',
    '来源分支：' + JSON.stringify(git.branch ?? git.type ?? '项目默认类型'),
    '目标分支：' + JSON.stringify(git.submoduleTargetBranch ?? '服务器项目配置'),
    '文件：' + JSON.stringify(git.paths),
    ...(git.message === undefined ? [] : ['提交信息：' + mekaPlanMessage(git.message)])].join('；');
}

function mekaRunAction(runId: string): string {
  let hash = 7;
  for (const character of runId) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
  return 'm' + hash.toString(16).padStart(8, '0') + ':cx';
}

/**
 * 开发模式专用：插件通过 cindy.send 直接请求批次批准时，宿主没有经过卡片点击的
 * `noteMekaAction`（真实点击路径仍会登记）。这里用 runId + 卡片修订合成同一动作 id，
 * 复用 note/approve 的修订校验；正式包永远不会调用（调用点有 `!app.isPackaged` 门）。
 */
export function mekaDevSyntheticConfirmActionId(runId: string, revision: string): string {
  return mekaRunAction(runId) + ':' + revision;
}

export const MEKA_SUBMIT_CONFIRM_ACTION_RE = /^m[0-9a-f]{8}:cx(?::|$)/;
const MEKA_SUBMIT_HANDOFF_REVISION_RE = /^[A-Za-z0-9_-]{1,115}$/;

export function mekaSubmitHandoffRevision(runId: string, actionId: string): string | null | undefined {
  const legacy = mekaRunAction(runId);
  if (actionId === legacy) return null;
  const prefix = legacy + ':';
  const revision = actionId.startsWith(prefix) ? actionId.slice(prefix.length) : '';
  return MEKA_SUBMIT_HANDOFF_REVISION_RE.test(revision) ? revision : undefined;
}

function mekaWriteSucceeded(entry: MekaEntry, result: Record<string, unknown>): boolean {
  const outer = result.result;
  if (result.ok !== true || !mekaObject(outer) || outer.ok === false || outer.error) return false;
  const artifact = entry.ghostId === 'meka-p4' ? outer : outer.result;
  if (!mekaObject(artifact)) return false;
  if (entry.ghostId === 'meka-p4') {
    return artifact.status === 'submitted' && Number.isSafeInteger(Number(artifact.reviewId)) &&
      Number(artifact.reviewId) > 0 && typeof artifact.reviewUrl === 'string' && artifact.reviewUrl.length > 0;
  }
  return outer.operation === 'git_submit' && artifact.status === 'submitted' &&
    mekaObject(artifact.mergeRequest) && typeof artifact.mergeRequest.url === 'string' && artifact.mergeRequest.url.length > 0;
}

function mekaDenied(errorCode = 'PERMISSION_DENIED'): Record<string, unknown> {
  return { ok: false, errorCode, message: 'Meka 提交批次尚未批准、已失效或与批准内容不一致。' };
}

export class MekaSubmitApproval {
  private readonly actions = new Map<string, { action: MekaAction; expiresAt: number }>();
  private readonly batches = new Map<string, MekaBatch>();

  constructor(private readonly ports: {
    resolveTarget(ghostId: string): MekaTarget | null;
    mekaSourceEligible?: (ghostId: string) => boolean;
    resolveSessionId?: (ghostId: string, callId: string) => string | null;
    confirm(ghostId: string, body: string): Promise<boolean>;
    now?: () => number;
  }) {}

  private now(): number { return this.ports.now?.() ?? Date.now(); }

  private sweep(): void {
    const now = this.now();
    for (const [key, value] of this.actions) if (value.expiresAt <= now) this.actions.delete(key);
    for (const [key, value] of this.batches) if (value.expiresAt <= now) this.batches.delete(key);
  }

  noteMekaAction(action: MekaAction): void {
    if (mekaSubmitHandoffRevision(action.runId, action.actionId) === undefined || !action.isCurrent()) return;
    this.sweep();
    for (const [key, batch] of this.batches) {
      if (batch.action.callId === action.callId && batch.action.ghostId === action.ghostId) this.batches.delete(key);
    }
    this.actions.set(action.callId, { action, expiresAt: this.now() + 120_000 });
  }

  async approve(ghostId: string, payload: Record<string, unknown>, senderIsCurrent: () => boolean) {
    this.sweep();
    const { callId, runId, revision, summary, entries } = payload;
    if (typeof callId !== 'string' || typeof runId !== 'string' || !/^run-[a-z0-9]+-[0-9a-f]{8}$/.test(runId) ||
      typeof revision !== 'string' || !revision || revision.length > 256_000 ||
      typeof summary !== 'string' || summary.length > 4_000 ||
      !Array.isArray(entries) || entries.length === 0 || entries.length > 32) return mekaDenied('INVALID_PARAMS');
    const source = this.actions.get(callId);
    if (!senderIsCurrent()) return mekaDenied();
    let sourceAction = source?.action;
    if (!sourceAction) {
      // 同一张卡已经进入原生确认/批次执行时，不允许再合成第二次批准。
      for (const batch of this.batches.values()) {
        if (batch.action.callId === callId && batch.action.ghostId === ghostId) return mekaDenied();
      }
      // 插件直接发 approve（旧宿主/打包版本地 dev 插件）不一定经过 note；只要来源
      // 是本机已启用的 meka-submit，就按 payload 的 runId+revision 合成一次动作。
      // 真正的批准点仍是下面的原生确认框，不能用来源缺失吞掉用户操作。
      if (this.ports.mekaSourceEligible?.(ghostId) === false) return mekaDenied();
      sourceAction = {
        callId, actionId: mekaRunAction(runId) + ':' + revision, runId, ghostId,
        sessionId: this.ports.resolveSessionId?.(ghostId, callId) ?? '', isCurrent: senderIsCurrent,
      };
      if (mekaSubmitHandoffRevision(runId, sourceAction.actionId) === undefined) return mekaDenied();
    } else if (sourceAction.ghostId !== ghostId || sourceAction.runId !== runId ||
      !sourceAction.isCurrent()) return mekaDenied();
    if (sourceAction && source?.action) {
      const handoffRevision = mekaSubmitHandoffRevision(runId, sourceAction.actionId);
      if (handoffRevision === undefined || (handoffRevision !== null && revision !== handoffRevision)) return mekaDenied();
    }
    const plan: MekaEntry[] = [];
    const labels: string[] = [];
    const targets = new Set<string>();
    for (const raw of entries) {
      if (!mekaObject(raw) || !mekaText(raw.targetId) || raw.targetId.length > 128 || targets.has(raw.targetId) ||
        typeof raw.ghostId !== 'string' || typeof raw.tool !== 'string' || !mekaObject(raw.args)) return mekaDenied('INVALID_PARAMS');
      const request = { ghostId: raw.ghostId, tool: raw.tool, args: raw.args };
      const label = mekaPlanLine(request);
      const target = label && this.ports.resolveTarget(request.ghostId);
      if (!target) return mekaDenied('MEKA_BATCH_TARGET_UNSUPPORTED');
      let encoded: string;
      try { encoded = JSON.stringify(request.args); } catch { return mekaDenied('INVALID_PARAMS'); }
      if (encoded.length > 32_000) return mekaDenied('INVALID_PARAMS');
      plan.push({ ...request, args: JSON.parse(encoded), ...target, targetId: raw.targetId });
      targets.add(raw.targetId);
      labels.push((labels.length + 1) + '. ' + label);
    }
    const body = ['将按下列顺序执行。任一失败或结果未知时停止。', ...labels, summary].join('\n\n');
    if (body.length > 16_000) return mekaDenied('MEKA_BATCH_PLAN_TOO_LARGE');
    const approvalId = randomUUID();
    const action = { ...sourceAction, isCurrent: () => sourceAction.isCurrent() && senderIsCurrent() };
    const batch = { action, runId, revision, entries: plan, next: 0, expiresAt: this.now() + 120_000, pending: true };
    this.actions.delete(callId);
    this.batches.set(approvalId, batch);
    let confirmed = false;
    try { confirmed = await this.ports.confirm(ghostId, body); } catch {}
    if (!confirmed || this.batches.get(approvalId) !== batch || !action.isCurrent() || batch.expiresAt <= this.now()) {
      this.batches.delete(approvalId);
      return confirmed ? mekaDenied('MEKA_BATCH_EXPIRED')
        : { ...mekaDenied('MEKA_BATCH_NOT_CONFIRMED'), confirmed: false };
    }
    batch.expiresAt = this.now() + 15 * 60_000;
    batch.pending = false;
    return { ok: true, approvalId };
  }

  async execute(
    ghostId: string, payload: Record<string, unknown>, request: GhostExecutorCallRequest,
    run: (binding: MekaExecutorBinding) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    this.sweep();
    const approvalId = payload.approvalId;
    if (typeof approvalId !== 'string') return mekaDenied();
    const batch = this.batches.get(approvalId);
    if (!batch || batch.action.ghostId !== ghostId || batch.action.callId !== payload.callId) return mekaDenied();
    const entry = batch.entries[batch.next];
    const isCurrent = () => {
      if (this.batches.get(approvalId) !== batch || batch.expiresAt <= this.now() || !batch.action.isCurrent()) return false;
      const current = this.ports.resolveTarget(request.ghostId);
      return current?.instanceId === entry.instanceId && current.receipt === entry.receipt;
    };
    if (batch.pending || !entry || entry.targetId !== payload.targetId || entry.ghostId !== request.ghostId ||
      entry.tool !== request.tool || !isDeepStrictEqual(entry.args, request.args) || !isCurrent() ||
      (payload.runId !== undefined && payload.runId !== batch.runId) ||
      (payload.revision !== undefined && payload.revision !== batch.revision)) {
      this.batches.delete(approvalId);
      return mekaDenied();
    }
    batch.pending = true;
    batch.next += 1;
    try {
      const binding = { entry, sessionId: batch.action.sessionId, isCurrent, used: false };
      const result = await run(binding);
      if (result.ok === true && !binding.used &&
        !(entry.ghostId === 'meka-p4' && mekaObject(result.result) && result.result.created === false && result.result.appended === false)) {
        this.batches.delete(approvalId);
        return { ok: false, errorCode: 'EXECUTION_UNKNOWN', message: '执行器没有兑现本次批次批准；请先核对写入结果。' };
      }
      if (!mekaWriteSucceeded(entry, result) || batch.next === batch.entries.length) this.batches.delete(approvalId);
      return result;
    } catch (error) {
      this.batches.delete(approvalId);
      throw error;
    } finally {
      batch.pending = false;
    }
  }
}
