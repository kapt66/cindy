import { z } from 'zod';

const layer = z.enum(['p4_cli', 'swarm', 'mcpr_runtime', 'mcpr_gateway', 'gitlab', 'psb', 'host_ipc', 'scope_policy']);
const stage = z.enum(['discover', 'scan', 'preflight', 'prepare', 'publish', 'register_psb', 'cleanup', 'diagnose']);
const recoveryStrategy = z.enum(['agent_auto', 'agent_confirm', 'user_action', 'readonly_reconcile', 'fatal']);
const causeSchema = z.object({
  command: z.string(), exitCode: z.number(), signal: z.string(), httpStatus: z.number(), upstreamCode: z.string(),
  stderrTail: z.string(), stdoutTail: z.string(), remoteNotices: z.array(z.string()), conflictingPaths: z.array(z.string()),
  lockedBy: z.string(), failedStep: z.string(), traceId: z.string(),
}).partial();

const errorSchema = z.object({
  code: z.string().min(1), layer, stage, recoverable: z.boolean(), recoveryStrategy,
  summary: z.string().min(1), cause: causeSchema.optional(), suggestedActions: z.array(z.string()),
});

export type StructuredSubmitError = z.infer<typeof errorSchema>;

const serializedErrorMarker = '\n[MEKA_SUBMIT_DETAILS]';
const credentialName = /\b(?:authorization|proxy-authorization|(?:set-)?cookie|p4(?:passwd|[ _-]?tickets?)|lease[ _-]?token|access[ _-]?token|refresh[ _-]?token|token|password|secret|api[ _-]?key|x-api-key)\b/iu;

export function redactSubmitCredentials(value: string): string {
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/-----BEGIN[^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END[^\r\n]*PRIVATE KEY-----|$)/giu, '[redacted private key]')
    .replace(/(["']?(?:authorization|proxy-authorization)["']?[ \t]*:[ \t]*)(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*'|(?:Bearer|Basic)[ \t]+[^\s"',;]+|\[redacted\]|[^\r\n]+)/giu, '$1[redacted]')
    .replace(/(["']?(?:set-)?cookie["']?[ \t]*:[ \t]*)(?:"(?:\\.|[^"\r\n])*"|'(?:\\.|[^'\r\n])*'|[^\r\n]+)/giu, '$1[redacted]')
    .replace(new RegExp('(' + credentialName.source + '["\']?\\s*[:=]\\s*)(?:"(?:\\\\.|[^"\\r\\n])*"|\'(?:\\\\.|[^\'\\r\\n])*\'|[^\\s"\',;，。&#]+)', 'giu'), '$1[redacted]')
    .replace(/\b(?:Bearer|Basic)\s+(?!\[redacted\])[^\s"',;，。]+|\b(?:glpat-|ghp_|sk-)[A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{12,}(?:\.[A-Za-z0-9_-]+){0,2}/giu, '[redacted]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/giu, '$1[redacted]@')
    .replace(/(\([^\r\n()]+\)\s+)[a-f\d]{32}(?=\s|$)/giu, '$1[redacted]');
}

export function redactSubmitErrorText(value: unknown, limit = 8192): string {
  if (typeof value !== 'string') return '';
  return redactSubmitCredentials(value)
    .replace(/(?:^|\n)[\t ]+at\s+[^\n]+(?=\n|$)/gu, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '')
    .trim().slice(0, limit);
}

export function submitErrorRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export async function readSubmitErrorBody(response: Response, limit = 16 * 1024): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let remaining = limit;
  let text = '';
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value.subarray(0, remaining);
      text += decoder.decode(bytes, { stream: true });
      remaining -= bytes.byteLength;
    }
    return text + decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function submitErrorBodyRecord(text: string): Record<string, unknown> | undefined {
  try {
    const body = submitErrorRecord(JSON.parse(text));
    return submitErrorRecord(body?.error) ?? body;
  } catch {
    return undefined;
  }
}

function errorText(value: unknown): string {
  return redactSubmitErrorText(value, 4096);
}

function errorList(value: unknown): string[] {
  return (Array.isArray(value) ? value.slice(0, 30) : [value]).map(errorText).filter(Boolean);
}

export function readSubmitErrorCause(value: unknown): StructuredSubmitError['cause'] {
  const row = submitErrorRecord(value);
  if (!row) return;
  const parsed = causeSchema.safeParse(Object.fromEntries(Object.keys(causeSchema.shape).flatMap<[string, string | number | string[]]>(key => {
    const field = row[key];
    if (key === 'exitCode' || key === 'httpStatus') return typeof field === 'number' && Number.isFinite(field) ? [[key, field]] : [];
    if (key === 'remoteNotices' || key === 'conflictingPaths') {
      const entries = errorList(field);
      return entries.length ? [[key, entries]] : [];
    }
    const text = redactSubmitErrorText(field, 8192);
    return text ? [[key, text]] : [];
  })));
  return parsed.success && Object.keys(parsed.data).length ? parsed.data : undefined;
}

export function sanitizeSubmitError(error: StructuredSubmitError): StructuredSubmitError {
  return {
    code: redactSubmitErrorText(error.code, 128), layer: error.layer, stage: error.stage,
    recoverable: error.recoverable, recoveryStrategy: error.recoveryStrategy,
    summary: errorText(error.summary), cause: readSubmitErrorCause(error.cause), suggestedActions: errorList(error.suggestedActions),
  };
}

export function readStructuredSubmitError(value: unknown): StructuredSubmitError | undefined {
  const row = submitErrorRecord(value);
  for (const candidate of [row?.details, row?.structuredError, row?.cause, row]) {
    const parsed = errorSchema.safeParse(candidate);
    if (parsed.success) return sanitizeSubmitError(parsed.data);
  }
  if (typeof row?.message !== 'string') return;
  const offset = row.message.lastIndexOf(serializedErrorMarker);
  if (offset < 0) return;
  try {
    const parsed = errorSchema.safeParse(JSON.parse(row.message.slice(offset + serializedErrorMarker.length)));
    if (parsed.success) return sanitizeSubmitError(parsed.data);
  } catch {
    return undefined;
  }
}

export function submitErrorMessage(error: unknown): string {
  const row = submitErrorRecord(error);
  const cause = submitErrorRecord(row?.cause);
  const raw = row?.message ?? error;
  const message = errorText(typeof raw === 'string' ? raw.split(serializedErrorMarker, 1)[0] : raw);
  if (!cause) return message;
  const detail = errorText(cause.message ?? cause.code);
  return detail && !message.includes(detail) ? [message, detail].filter(Boolean).join(' · ') : message;
}

type ErrorDefaults = Pick<StructuredSubmitError, 'code' | 'layer' | 'stage' | 'summary'>
  & Partial<Pick<StructuredSubmitError, 'recoveryStrategy' | 'cause' | 'suggestedActions'>>;

export function toStructuredSubmitError(error: unknown, defaults: ErrorDefaults): StructuredSubmitError {
  const existing = readStructuredSubmitError(error);
  if (existing) return existing;
  const row = submitErrorRecord(error);
  const nested = submitErrorRecord(row?.cause);
  const status = row?.httpStatus ?? row?.status ?? row?.statusCode;
  const code = errorText(row?.code ?? nested?.code) || defaults.code;
  const recovery = defaults.recoveryStrategy ?? 'user_action';
  return sanitizeSubmitError({
    code, layer: defaults.layer, stage: defaults.stage, recoverable: recovery !== 'fatal', recoveryStrategy: recovery,
    summary: submitErrorMessage(error) || defaults.summary,
    cause: {
      ...defaults.cause, ...readSubmitErrorCause(row?.details), ...readSubmitErrorCause(row),
      ...(typeof status === 'number' ? { httpStatus: status } : {}),
    },
    suggestedActions: defaults.suggestedActions ?? [],
  });
}

export class SubmitError extends Error {
  readonly details: StructuredSubmitError;
  readonly code: string;

  constructor(details: StructuredSubmitError) {
    const sanitized = sanitizeSubmitError(details);
    super(sanitized.summary);
    this.details = sanitized;
    this.code = sanitized.code;
  }
}

export interface SubmitIpcFailure {
  mekaSubmitFailure: true;
  code?: string;
  message: string;
  details: StructuredSubmitError;
}

export function readSubmitIpcFailure(value: unknown): SubmitIpcFailure | undefined {
  const row = submitErrorRecord(value);
  if (row?.mekaSubmitFailure !== true) return;
  const details = readStructuredSubmitError(row);
  if (!details) return;
  return { mekaSubmitFailure: true, code: redactSubmitErrorText(row.code, 128) || undefined,
    message: redactSubmitErrorText(row.message) || details.summary, details };
}

export function serializeSubmitErrorMessage(message: string, details: StructuredSubmitError): string {
  return message + serializedErrorMarker + JSON.stringify(sanitizeSubmitError(details));
}

export function unwrapSubmitIpcResult<T>(value: T, serializeDetails = false): T {
  const failure = readSubmitIpcFailure(value);
  if (!failure) return value;
  const message = serializeDetails ? serializeSubmitErrorMessage(failure.message, failure.details) : failure.message;
  throw Object.assign(new Error(message), { code: failure.code, details: failure.details });
}
