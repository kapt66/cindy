import type { ChatMessage } from '@/lib/makerChatStore';
import { existingMekaSubmitReceipt, mekaSubmitNumberId as numberId, safeMekaSubmitHttpsUrl } from '../../../shared/meka-submit-receipt';

const submitTool = /^(?:mcp__meka_submit__|mcp:meka_submit:)?(meka_p4_request_review|meka_git_request_mr|meka_review_lookup)$/u;
const directToolName = (use: ChatMessage) => submitTool.exec(use.mcpToolName ?? '') ?? submitTool.exec(use.toolName ?? '');
const maxResultLength = 512 * 1024;
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined;
const names = (value: unknown) => Array.isArray(value) ? value.slice(0, 32).flatMap(item => string(item) ?? []) : [];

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
  if (text.length > maxResultLength) return;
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

function submitExecSource(use: ChatMessage): string | undefined {
  if ((use.mcpToolName ?? use.toolName) !== 'exec') return;
  const args = use.toolInput;
  const code = record(args)?.code;
  try {
    const source = typeof args === 'string' ? args : typeof code === 'string' ? code : JSON.stringify(args);
    if (source && /meka_(?:p4_request_review|git_request_mr|review_lookup)\b/u.test(source)) return source;
  } catch {}
}

function isExactLookup(use: ChatMessage) {
  const input = typeof use.toolInput === 'string' ? parseResult(use.toolInput) : record(use.toolInput);
  return input?.mode === 'status' && Boolean(numberId(input.externalId) || string(input.runId));
}

function* execReceiptObjects(output: string) {
  if (output.length > maxResultLength) return;
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < output.length; index++) {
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
      if (depth === 0) yield parseResult(output.slice(start, index + 1));
    }
  }
}

function receipt(use: ChatMessage, value: Record<string, unknown> | undefined, toolUseId: string,
  kind: MekaSubmitChatReceipt['kind'], requireReviewUrl = false): MekaSubmitChatReceipt | undefined {
  if (value?.ok !== true || value.isError === true || (value.kind !== undefined && value.kind !== kind)) return;
  const p4 = kind === 'p4_review';
  const externalId = numberId(p4 ? value.reviewId : value.mrIid);
  const jiraKey = string(value.jiraKey);
  const reviewUrl = safeMekaSubmitHttpsUrl(p4 ? value.reviewUrl : value.mrUrl);
  if (!externalId || !jiraKey || !/^[A-Z][A-Z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(jiraKey) || (requireReviewUrl && !reviewUrl)) return;
  const input = record(use.toolInput);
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
    changelist: p4 ? numberId(value.changelist) : undefined,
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

function lookupReceipt(use: ChatMessage, value: Record<string, unknown> | undefined, toolUseId: string, allowLegacy: boolean) {
  if (!value || value.isError === true || value.ok === false || 'returnedCount' in value || 'totalCount' in value) return;
  const run = record(value.run) ?? (Array.isArray(value.items) && value.items.length === 1 ? record(value.items[0]) : undefined);
  const existing = record(value.receipt) ?? (value.existing === true ? value :
    allowLegacy && value.syncStatus === 'synced' && run ? existingMekaSubmitReceipt(run) : undefined);
  if (existing?.existing !== true || (existing.kind !== 'p4_review' && existing.kind !== 'gitlab_mr')) return;
  return receipt(use, existing, toolUseId, existing.kind, true);
}

export function collectMekaSubmitReceipts(messages: readonly ChatMessage[]) {
  const byAssistant = new Map<string, MekaSubmitChatReceipt[]>();
  const tools = new Map<string, ChatMessage>();
  let publications = new Map<string, MekaSubmitChatReceipt>();
  let assistant: string | undefined;
  const flush = () => {
    if (assistant && publications.size) byAssistant.set(assistant, [...publications.values()]);
    publications = new Map();
    tools.clear();
    assistant = undefined;
  };
  const add = (publication: MekaSubmitChatReceipt | undefined) => {
    if (!publication) return;
    const key = publication.kind + ':' + publication.externalId;
    if (!publications.has(key) || !publication.existing) publications.set(key, publication);
  };
  for (const message of messages) {
    if (message.role === 'user' && message.delivery !== 'steer' && !message.isSyntheticTrigger) flush();
    if (message.role === 'assistant' && !message.systemCardType && message.content.trim()) assistant = message.clientId;
    if (message.role === 'tool_use' && (directToolName(message) || submitExecSource(message))) {
      tools.set(message.toolUseId ?? message.clientId, message);
    }
    if (message.role === 'tool_result' && message.toolUseId) {
      const use = tools.get(message.toolUseId);
      if (!use) continue;
      const match = directToolName(use);
      if (match) {
        const value = parseResult(message.content);
        if (match[1] === 'meka_review_lookup') {
          if (isExactLookup(use)) add(lookupReceipt(use, value, message.toolUseId, true));
        } else {
          const kind = match[1] === 'meka_p4_request_review' ? 'p4_review' : 'gitlab_mr';
          add(receipt(use, value, message.toolUseId, kind));
        }
        continue;
      }
      const source = submitExecSource(use);
      if (!source) continue;
      const lookup = source.includes('meka_review_lookup');
      const legacy = /\bmode["']?\s*:\s*["']status["']/u.test(source) && /\b(?:externalId|runId)["']?\s*:/u.test(source);
      for (const value of execReceiptObjects(message.content)) {
        if (lookup) add(lookupReceipt(use, value, message.toolUseId, legacy));
        const kind = value?.kind;
        if (value?.existing === true) continue;
        if (kind === 'p4_review' && source.includes('meka_p4_request_review') ||
            kind === 'gitlab_mr' && source.includes('meka_git_request_mr')) {
          add(receipt(use, value, message.toolUseId, kind, true));
        }
      }
    }
  }
  flush();
  return byAssistant;
}
