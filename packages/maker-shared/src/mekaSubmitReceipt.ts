import { parseMessageToolUse } from './messageNormalize.js';
import { historyViewLeaves, type HistoryMessageSource, type HistoryViewItem } from './historyView.js';
import { isSteerUserRow } from './messageRender.js';
import { isContinuationMessage, isSyntheticTriggerContent } from './syntheticTrigger.js';

export function safeMekaSubmitHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//iu.test(value) || /[\s\\\p{Cc}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return url.href;
  } catch {}
}

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function receiptText(value: unknown) {
  return typeof value === 'string' ? value.replace(/\p{Cs}/gu, '\uFFFD').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 512) || undefined : undefined;
}

function receiptNames(value: unknown, field: 'email' | 'name') {
  return Array.isArray(value) ? value.slice(0, 32).flatMap(item => receiptText(record(item)?.[field] ?? item) ?? []) : [];
}

export function mekaSubmitNumberId(value: unknown): string | undefined {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return /^[1-9]\d{0,15}$/u.test(text) ? text : undefined;
}

export function existingMekaSubmitReceipt(run: Record<string, unknown>, psbReviewUrl?: (jiraKey: string) => string) {
  const jiraKey = receiptText(run.jiraKey);
  if (!jiraKey || !/^[A-Z][A-Z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(jiraKey)) return;
  const external = record(run.externalReview);
  const swarm = record(run.externalP4Review) ?? external;
  const mrIid = run.mrIid ?? run.mergeRequestIid ?? external?.mergeRequestIid;
  const p4 = run.targetType === 'local_p4' || run.kind === 'p4_review' || (mrIid == null && (
    run.swarmReviewId != null || run.reviewId != null || swarm?.reviewId != null || typeof run.repoKey === 'string' && run.repoKey.startsWith('p4:')
  ));
  const externalId = mekaSubmitNumberId(p4 ? run.swarmReviewId ?? run.reviewId ?? swarm?.reviewId ?? run.externalId : mrIid ?? run.externalId);
  if (!externalId) return;
  const url = (p4 ? [run.reviewUrl, swarm?.reviewUrl] : [run.mrUrl, run.mergeRequestUrl, external?.mergeRequestUrl, run.reviewUrl])
    .map(safeMekaSubmitHttpsUrl).find(Boolean);
  if (!url) return;
  const title = receiptText(run.submitTitle ?? run.displayTitle);
  const jiraPrefix = new RegExp('^(?:\\[' + jiraKey + '\\]|' + jiraKey + '(?![\\w-]))[ :：–—-]*', 'iu');
  const summary = receiptText(run.submitSummary ?? run.summary) ?? title?.replace(jiraPrefix, '');
  const reviewers = receiptNames(run.requestedReviewers ?? run.reviewers, 'email');
  const reviewerNames = receiptNames(run.reviewerNames ?? run.displayReviewers ?? run.reviewers, 'name');
  const filesCount = run.filesCount ?? run.fileCount ?? (Array.isArray(run.authorizedPaths) ? run.authorizedPaths.length : undefined);
  return {
    ok: true as const, existing: true as const, jiraKey, summary: summary || undefined, reviewers, reviewerNames,
    jiraUrl: safeMekaSubmitHttpsUrl(run.jiraUrl), psbUrl: safeMekaSubmitHttpsUrl(psbReviewUrl?.(jiraKey) ?? run.psbUrl),
    filesCount: typeof filesCount === 'number' && Number.isSafeInteger(filesCount) && filesCount >= 0 ? filesCount : undefined,
    pipelineStage: receiptText(run.pipelineStage),
    ...(p4 ? { kind: 'p4_review' as const, reviewId: externalId, reviewUrl: url,
      changelist: mekaSubmitNumberId(run.clNumber ?? run.changelist ?? swarm?.changelist) } : { kind: 'gitlab_mr' as const, mrIid: externalId, mrUrl: url,
      repository: receiptText(run.repository ?? run.repoDisplayName ?? run.remoteRepoAddress ?? run.repoKey),
      submodulePath: receiptText(run.submodulePath) }),
  };
}

const submitTool = /^(?:mcp__meka_submit__|mcp:meka_submit:)?(meka_p4_request_review|meka_git_request_mr|meka_review_lookup)$/u;
const proxyTool = /^(mcp__meka_submit__|mcp:meka_submit:)?run_tool$/u;
const maxResultLength = 512 * 1024;
const maxReceiptEnvelopeLength = 8 * 1024 * 1024;
const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined;
const names = (value: unknown) => Array.isArray(value) ? value.slice(0, 32).flatMap(item => string(item) ?? []) : [];
export interface MekaSubmitMessage {
  clientId: string;
  role: string;
  content: unknown;
  createdAt?: string;
  toolUseId?: string | null;
  toolName?: string;
  mcpToolName?: string;
  toolInput?: unknown;
  delivery?: string;
  isSyntheticTrigger?: boolean;
  systemCardType?: string;
  agentMeta?: object | null;
  mekaSubmitReceipts?: readonly MekaSubmitChatReceipt[];
}
type ToolInput = Record<string, unknown> | undefined;
type DirectCall = { name: string; input: ToolInput };
type ExecCall = { toolUseId: string; tools: ReadonlySet<string> };
export type MekaSubmitCall = { direct: DirectCall } | { exec: ExecCall } | { cellId: string };

export interface MekaSubmitChatReceipt {
  toolUseId: string;
  kind: 'p4_review' | 'gitlab_mr';
  externalId: string;
  changelist?: string;
  repository?: string;
  submodulePath?: string;
  jiraKey: string;
  summary?: string;
  reviewers: string[];
  filesCount?: number;
  reviewUrl?: string;
  jiraUrl?: string;
  psbUrl?: string;
  existing?: boolean;
  pipelineStage?: string;
  revert?: 'reverted' | 'kept' | 'partial' | 'failed' | 'skipped';
}

function parseResult(text: string): Record<string, unknown> | undefined {
  if (text.length > maxReceiptEnvelopeLength) return;
  try {
    const value: unknown = JSON.parse(text);
    const envelope = record(value);
    if (envelope?.isError === true || envelope?.ok === false) return;
    if (envelope?.ok === true) return envelope;
    const structured = record(envelope?.structuredContent);
    if (structured) return structured;
    const content = Array.isArray(value) ? value : envelope?.content;
    if (Array.isArray(content) && content.length === 1) {
      const block = record(content[0]);
      if (block?.type === 'text' && typeof block.text === 'string') return record(JSON.parse(block.text));
    }
    return envelope;
  } catch {}
}

function submitExecTools(args: unknown): ReadonlySet<string> | undefined {
  const code = record(args)?.code;
  try {
    const source = typeof args === 'string' ? args : typeof code === 'string' ? code : JSON.stringify(args);
    const tools = new Set(source?.match(/\bmeka_(?:p4_request_review|git_request_mr|review_lookup)\b/gu));
    if (tools.size) return tools;
  } catch {}
}

function inputRecord(input: unknown): ToolInput {
  if (typeof input !== 'string') return record(input);
  if (input.length > maxResultLength) return;
  try { return record(JSON.parse(input)); } catch {}
}

export function identifyMekaSubmitCall(use: MekaSubmitMessage, toolUseId: string): MekaSubmitCall | undefined {
  const stored = use.toolName === undefined && use.mcpToolName === undefined
    ? parseMessageToolUse({ role: use.role, content: inputRecord(use.content), toolUseId }) : undefined;
  const inputValue = stored ? stored.input : use.toolInput;
  const toolName = stored?.toolName ?? use.toolName;
  const name = stored?.mcpToolName ?? use.mcpToolName ?? toolName ?? '';
  if (name === 'cindy_mcp_call_tool') {
    const input = inputRecord(inputValue);
    const tool = input?.server === 'meka_submit' && typeof input.tool === 'string' ? submitTool.exec(input.tool) : null;
    return tool ? { direct: { name: tool[1], input: inputRecord(input?.args) } } : undefined;
  }
  const proxy = proxyTool.exec(name);
  if (proxy) {
    if (!proxy[1]) return;
    const input = inputRecord(inputValue);
    const tool = typeof input?.name === 'string' ? submitTool.exec(input.name) : null;
    if (tool) return { direct: { name: tool[1], input: inputRecord(input?.arguments) } };
    return;
  }
  const match = submitTool.exec(name) ?? (/^mcp(?::|__)/u.test(name) ? null : submitTool.exec(toolName ?? ''));
  if (match) return { direct: { name: match[1], input: inputRecord(inputValue) } };
  const tools = name === 'exec' ? submitExecTools(inputValue) : undefined;
  if (tools) return { exec: { toolUseId, tools } };
  if (name === 'wait') {
    const cellId = execCellId(inputRecord(inputValue)?.cell_id);
    if (cellId) return { cellId };
  }
}

function isExactLookup(input: ToolInput) {
  return input?.mode === 'status' && input.showReceipt === true && Boolean(mekaSubmitNumberId(input.externalId) || string(input.runId));
}

function execCellId(value: unknown): string | undefined {
  const id = typeof value === 'number' ? String(value) : value;
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/u.test(id) ? id : undefined;
}

function yieldedCellId(output: string): string | undefined {
  const prefix = output.slice(0, 16_384);
  const header = prefix.split(/^Output:\s*$/mu, 1)[0];
  const body = parseResult(prefix);
  const yielded = /(?:^|\r?\n)Script running with cell ID[ \t]+([\w-]+)(?=[ \t\r\n]|$)/iu.exec(header)?.[1] ??
    /(?:^|\r?\n)[ \t]*cell_id(?:[ \t]*:[ \t]*|[ \t]+)["']([\w-]+)["']/u.exec(header)?.[1];
  return execCellId(body?.cell_id ?? yielded);
}

function* execReceiptObjects(output: string, startAt = 0) {
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let index = startAt; index < output.length; index++) {
    const character = output[index];
    if (depth === 0) {
      if (character === '{') {
        start = index;
        depth = 1;
      }
    } else if (quoted) {
      if (character === '\\') index++;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{') depth++;
    else if (character === '}') {
      depth--;
      if (depth === 0 && index + 1 - start <= maxReceiptEnvelopeLength) yield parseResult(output.slice(start, index + 1));
    }
  }
}

function receipt(input: ToolInput, value: Record<string, unknown> | undefined, toolUseId: string,
  kind: MekaSubmitChatReceipt['kind'], requireReviewUrl = false): MekaSubmitChatReceipt | undefined {
  if (value?.ok !== true || value.isError === true || (value.kind !== undefined && value.kind !== kind)) return;
  const p4 = kind === 'p4_review';
  const externalId = mekaSubmitNumberId(p4 ? value.reviewId : value.mrIid);
  const jiraKey = string(value.jiraKey);
  const reviewUrl = safeMekaSubmitHttpsUrl(p4 ? value.reviewUrl : value.mrUrl);
  if (!externalId || !jiraKey || !/^[A-Z][A-Z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(jiraKey) || (requireReviewUrl && !reviewUrl)) return;
  const inputFiles = p4 ? input?.files : input?.paths;
  const reviewers = names(value.reviewerNames);
  const status = record(value.localRevert)?.status;
  const revert = p4 ? status === 'reverted' || value.reverted === true ? 'reverted'
    : status === 'partial' || status === 'failed' || status === 'skipped' ? status
      : value.reverted === false ? 'kept' : undefined : undefined;
  return {
    toolUseId, kind, externalId, jiraKey, revert,
    ...(value.existing === true && { existing: true, pipelineStage: string(value.pipelineStage) }),
    summary: string(value.summary) ?? string(input?.summary) ?? string(value.jiraTitle),
    changelist: p4 ? mekaSubmitNumberId(value.changelist) : undefined,
    repository: p4 ? undefined : string(value.repository),
    submodulePath: p4 ? undefined : string(value.submodulePath) ?? string(input?.submodulePath),
    reviewers: reviewers.length ? reviewers : names(value.reviewers),
    filesCount: typeof value.filesCount === 'number' && Number.isSafeInteger(value.filesCount) && value.filesCount >= 0 ? value.filesCount :
      Array.isArray(inputFiles) ? inputFiles.length : undefined,
    reviewUrl,
    jiraUrl: safeMekaSubmitHttpsUrl(value.jiraUrl),
    psbUrl: safeMekaSubmitHttpsUrl(value.psbUrl),
  };
}

function lookupReceipt(input: ToolInput, value: Record<string, unknown> | undefined, toolUseId: string, allowLegacy: boolean) {
  if (!value || value.isError === true || value.ok === false || 'returnedCount' in value || 'totalCount' in value) return;
  const run = record(value.run) ?? (Array.isArray(value.items) && value.items.length === 1 ? record(value.items[0]) : undefined);
  const existing = record(value.receipt) ?? (value.existing === true ? value :
    allowLegacy && value.syncStatus === 'synced' && run ? existingMekaSubmitReceipt(run) : undefined);
  if (existing?.existing !== true || (existing.kind !== 'p4_review' && existing.kind !== 'gitlab_mr')) return;
  return receipt(input, existing, toolUseId, existing.kind, true);
}

function* execReceipts({ tools, toolUseId }: ExecCall, output: string) {
  for (const value of execReceiptObjects(output)) {
    if (tools.has('meka_review_lookup') && record(value?.receipt)?.showReceipt === true) {
      yield lookupReceipt(undefined, value, toolUseId, false);
    }
    if (value?.existing === true) continue;
    const kind = value?.kind;
    if (kind === 'p4_review' && tools.has('meka_p4_request_review') ||
        kind === 'gitlab_mr' && tools.has('meka_git_request_mr')) {
      yield receipt(undefined, value, toolUseId, kind, true);
    }
  }
}

export function addMekaSubmitReceipt(receipts: Map<string, MekaSubmitChatReceipt>, value: MekaSubmitChatReceipt) {
  const key = value.kind + ':' + value.externalId;
  if (!receipts.has(key) || !value.existing) receipts.set(key, value);
}

export function readMekaSubmitReceipts(value: unknown): MekaSubmitChatReceipt[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 32).flatMap(item => {
    const row = record(item);
    const toolUseId = string(row?.toolUseId);
    const kind = row?.kind;
    if (!toolUseId || !row || (kind !== 'p4_review' && kind !== 'gitlab_mr')) return [];
    const parsed = receipt(undefined, { ...row, ok: true, reviewId: row.externalId, mrIid: row.externalId,
      mrUrl: row.reviewUrl, localRevert: { status: row.revert }, reverted: row.revert === 'kept' ? false : undefined },
    toolUseId, kind, row.existing === true);
    return parsed ? [parsed] : [];
  });
}

function resultText(value: unknown): string {
  if (typeof value === 'string') return value;
  const body = record(value);
  return typeof body?.text === 'string' ? body.text : JSON.stringify(value) ?? '';
}

export function createMekaSubmitReceiptReader() {
  const calls = new Map<string, MekaSubmitCall>();
  const cells = new Map<string, ExecCall>();
  return {
    reset() { calls.clear(); cells.clear(); },
    addCall(id: string, call: MekaSubmitCall) {
      calls.set(id, call);
      if (calls.size > 2048) calls.delete(calls.keys().next().value!);
    },
    readResult(id: string, content: unknown): MekaSubmitChatReceipt[] {
      const call = calls.get(id);
      if (!call) return [];
      const output = resultText(content);
      if (output.startsWith('<tool_use_error>')) return [];
      if ('direct' in call) {
        const { name, input } = call.direct;
        const value = parseResult(output);
        if (name === 'meka_review_lookup') {
          if (!isExactLookup(input)) return [];
          const prefix = /^\s*\{\s*"receipt"\s*:\s*/u.exec(output);
          const detail = value ?? (prefix ? { receipt: execReceiptObjects(output, prefix[0].length).next().value } : undefined);
          const existing = lookupReceipt(input, detail, id, true);
          return existing ? [existing] : [];
        }
        const publication = receipt(input, value, id, name === 'meka_p4_request_review' ? 'p4_review' : 'gitlab_mr');
        return publication ? [publication] : [];
      }
      const source = 'exec' in call ? call.exec : cells.get(call.cellId);
      if (!source) return [];
      const cell = yieldedCellId(output);
      if (cell) cells.set(cell, source);
      return [...execReceipts(source, output)].filter((row): row is MekaSubmitChatReceipt => !!row).slice(0, 32);
    },
  };
}

export function readMekaSubmitMessage(reader: ReturnType<typeof createMekaSubmitReceiptReader>, row: MekaSubmitMessage) {
  if (startsMekaSubmitTurn(row)) reader.reset();
  if (row.role === 'tool_use') {
    const id = row.toolUseId ?? parseMessageToolUse({ role: row.role, content: inputRecord(row.content) }).toolUseId ?? row.clientId;
    const call = identifyMekaSubmitCall(row, id);
    if (call) reader.addCall(id, call);
  }
  if (row.role !== 'tool_result') return [];
  const meta = record(row.agentMeta);
  const persisted = readMekaSubmitReceipts(row.mekaSubmitReceipts ?? meta?.mekaSubmitReceipts);
  const extracted = row.toolUseId ? reader.readResult(row.toolUseId, row.content) : [];
  return persisted.length ? persisted : extracted;
}

function startsMekaSubmitTurn(row: MekaSubmitMessage) {
  return row.role === 'user' && !isSteerUserRow(row) && !row.isSyntheticTrigger
    && !isContinuationMessage(row) && !isSyntheticTriggerContent(row.content);
}

export function collectMekaSubmitReceipts(messages: readonly MekaSubmitMessage[],
  history: readonly HistoryViewItem<HistoryMessageSource>[] = []) {
  const reader = createMekaSubmitReceiptReader();
  const turns = new Map<string, { assistant?: string; receipts: Map<string, MekaSubmitChatReceipt> }>();
  const visited = new Set<string>();
  const historyTurns: { user: string; time: number }[] = [];
  let user = '';
  function turn() {
    let entry = turns.get(user);
    if (!entry) turns.set(user, entry = { receipts: new Map() });
    return entry;
  }
  function visit(row: MekaSubmitMessage) {
    if (visited.has(row.clientId)) {
      if (startsMekaSubmitTurn(row) && user !== row.clientId) {
        user = row.clientId;
        reader.reset();
      }
      if (row.role === 'tool_result' || row.role === 'tool_use') {
        for (const value of readMekaSubmitMessage(reader, row)) addMekaSubmitReceipt(turn().receipts, value);
      }
      return;
    }
    visited.add(row.clientId);
    if (startsMekaSubmitTurn(row)) user = row.clientId;
    if (row.role === 'assistant' && !row.systemCardType && !record(row.agentMeta)?.systemCardType
      && typeof row.content === 'string' && row.content.trim()) {
      turn().assistant = row.clientId;
    }
    for (const value of readMekaSubmitMessage(reader, row)) addMekaSubmitReceipt(turn().receipts, value);
  }
  for (const item of historyViewLeaves(history)) {
    if (item.type === 'messages') {
      for (const row of item.messages) {
        visit(row);
        if (startsMekaSubmitTurn(row)) historyTurns.push({ user, time: Date.parse(row.createdAt) });
      }
    } else {
      for (const value of item.summary.mekaSubmitReceipts ?? []) addMekaSubmitReceipt(turn().receipts, value);
    }
  }
  const liveStart = Date.parse(messages[0]?.createdAt ?? '');
  if (Number.isFinite(liveStart) && historyTurns.length && !startsMekaSubmitTurn(messages[0])) {
    const precedingUser = historyTurns.findLast(({ time }) => time <= liveStart)?.user ?? '';
    if (precedingUser !== user) reader.reset();
    user = precedingUser;
  }
  for (const row of messages) visit(row);
  return new Map([...turns.values()].flatMap(({ assistant, receipts }) =>
    assistant && receipts.size ? [[assistant, [...receipts.values()]] as const] : []));
}
