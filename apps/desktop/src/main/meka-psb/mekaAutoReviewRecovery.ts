import { submitErrorRecord } from '../../shared/meka-submit-error.js';

export class MekaPsbTransportError extends Error {}

export type AutoReviewFaultCode = 'rate_limited' | 'upstream_5xx' | 'network_transient' | 'psb_unavailable'
  | 'quota_exhausted' | 'auth_expired' | 'remote_device_offline' | 'remote_runtime_unavailable' | 'no_output_timeout';

export function autoReviewExecutionKey(route: { engine: string; providerId?: string; model?: string; agentDeviceId?: string | null }) {
  return JSON.stringify([route.engine, route.providerId, route.model, route.agentDeviceId ?? null]);
}

const faultCopy: Record<AutoReviewFaultCode, [string, string]> = {
  rate_limited: ['模型服务已限流', '等待限流窗口结束，系统会自动重试'],
  upstream_5xx: ['模型上游服务暂时不可用', '等待服务恢复，系统会自动重试'],
  network_transient: ['模型连接中断或超时', '检查网络连接，系统会自动重试'],
  psb_unavailable: ['PSB 请求中断或服务暂时不可用', '等待 PSB 恢复并核对本次执行记录，系统会自动重试'],
  quota_exhausted: ['模型余额或额度不足', '补充额度或更换模型，恢复后会继续领取队列'],
  auth_expired: ['模型鉴权失效', '重新登录或更新模型凭据，恢复后会继续领取队列'],
  remote_device_offline: ['远程模型设备已离线', '保持设备在线并恢复连接，恢复在线后自动继续'],
  remote_runtime_unavailable: ['远端审查节点的 AI 运行时准备失败', '请联系管理员检查远端审查节点网络与运行时缓存，或临时切换其他引擎后重试'],
  no_output_timeout: ['AI 会话连续 5 分钟无输出或工具活动', '系统会自动重试，可检查模型连接及最后一次工具调用'],
};

export function faultReport(code: AutoReviewFaultCode, detail?: string): {
  failureCode: AutoReviewFaultCode; errorMessage: string; keepPending?: true; transientInfra?: true;
} {
  const [label, recovery] = faultCopy[code];
  const keepPending = code === 'quota_exhausted' || code === 'auth_expired' || code === 'remote_device_offline';
  const transientInfra = !keepPending && code !== 'remote_runtime_unavailable';
  return {
    failureCode: code,
    ...(keepPending ? { keepPending: true as const } : {}),
    ...(transientInfra ? { transientInfra: true as const } : {}),
    errorMessage: [label, detail, recovery].filter(Boolean).join(' · '),
  };
}

function remoteRuntimeUnavailableError(text: string): boolean {
  return /\b(?:PSB_AT_(?:BUNDLE_UNAVAILABLE|VERSION_MISMATCH|RUNTIME_UNAVAILABLE|DAEMON_FAILED|BRIDGE_FAILED|PLATFORM_UNSUPPORTED|MODE_NOT_WIRED)|AGENT_TUNNEL_HOST_FAILED|(?:(?:PSB|MCPR)_)?PI_(?:BINARY_MISSING|PROTOCOL_MISMATCH)|REMOTE_CC_MGR_INCOMPATIBLE_HELLO)\b/iu.test(text);
}

function networkError(text: string): boolean {
  return /\b(?:fetch failed|failed to fetch|network (?:error|is unreachable)|socket hang up|connection (?:reset|refused|closed|interrupted|lost)|(?:PSB|network) (?:still )?(?:disconnected|unreachable)|timed?\s*out|timeout|ECONN\w+|ENET\w+|EHOSTUNREACH|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|UND_ERR_\w+)\b|断网|网络中断|连接超时/iu.test(text);
}

export function isRetryablePsbError(error: unknown, allServerErrors = false): boolean {
  const value = submitErrorRecord(error);
  const status = value?.responseStatus;
  if (typeof status === 'number') {
    return status === 429 || (allServerErrors ? status >= 500 && status < 600 : [500, 502, 503, 504].includes(status));
  }
  const text = [value?.message, value?.code, submitErrorRecord(value?.cause)?.code, submitErrorRecord(value?.cause)?.message].join(' ');
  if (remoteRuntimeUnavailableError(text)) return false;
  return error instanceof MekaPsbTransportError || value?.name === 'TimeoutError' || networkError(text);
}

export function isRetryableHeartbeatError(error: unknown): boolean {
  if (isRetryablePsbError(error)) return true;
  const status = submitErrorRecord(error)?.responseStatus;
  return status === 401 || status === 409;
}

export function classifyAutoReviewFault(error: unknown, safeMessage: string): AutoReviewFaultCode | undefined {
  const value = submitErrorRecord(error);
  const cause = submitErrorRecord(value?.cause);
  const info = submitErrorRecord(value?.codexErrorInfo);
  const tag = typeof value?.codexErrorInfo === 'string' ? value.codexErrorInfo : Object.keys(info ?? {})[0];
  const http = tag ? submitErrorRecord(info?.[tag])?.httpStatusCode : undefined;
  const status = value?.errorStatus ?? value?.statusCode ?? value?.status ?? http
    ?? /\b(?:HTTP\s*|status(?: code)?\s*[:=]?\s*)(\d{3})\b/iu.exec(safeMessage)?.[1];
  const signals = [tag, value?.code, value?.reason, value?.sdkError, cause?.code, cause?.message, safeMessage].join(' ');
  if (/\b(?:REMOTE_DEVICE_OFFLINE|DEVICE_OFFLINE|device-offline)\b|remote (?:model )?device.*offline|远程.*设备.*离线/iu.test(signals)) return 'remote_device_offline';
  if (remoteRuntimeUnavailableError(signals)) return 'remote_runtime_unavailable';
  if (Number(status) === 402 || /usageLimitExceeded|insufficient[_ -](?:quota|balance|credits)|quota[_ -](?:exhausted|exceeded)|(?:out of|no remaining) (?:credits|quota)|(?:usage|credit) limit (?:reached|exceeded)|billing[_ -]hard[_ -]limit|余额不足|额度(?:不足|耗尽)/iu.test(signals)) return 'quota_exhausted';
  if (Number(status) === 401 || /unauthorized|invalid[_ -](?:api[_ -]?key|token)|missing bearer|oauth.*(?:expired|invalid)|(?:token|auth(?:entication)?)[_ -]expired|鉴权失效|凭据过期/iu.test(signals)) return 'auth_expired';
  if (Number(status) === 429 || /rate[_ -]?limit|too many requests|限流/iu.test(signals)) return 'rate_limited';
  if ([500, 502, 503, 504, 529].includes(Number(status)) || /overloaded|overload|serverOverloaded/iu.test(signals)) return 'upstream_5xx';
  if (networkError(signals)) return 'network_transient';
}

export const psbStatusBackoff = [1_000, 2_000, 4_000, 8_000, 8_000];
export const psbReleaseBackoff = [1_000, 2_000];

export async function withAutoReviewDeadline<T>(
  timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  signal.throwIfAborted();
  const timer = setTimeout(() => controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError')), timeoutMs);
  timer.unref();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, operation(signal)]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function retryAutoReviewPsb<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  pauses: readonly number[],
  options: { onRetry?: (error: unknown) => void; allServerErrors?: boolean } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withAutoReviewDeadline(5_000, operation);
    } catch (error) {
      const delay = pauses[attempt];
      if (delay === undefined || !isRetryablePsbError(error, options.allServerErrors)) throw error;
      options.onRetry?.(error);
      await new Promise<void>(resolve => setTimeout(resolve, delay).unref());
    }
  }
}
