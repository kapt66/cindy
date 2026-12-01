/**
 * Meka 提交流程卡：声明式卡面契约（Host ↔ meka-submit 插件 ↔ renderer）。
 *
 * 事实边界：
 * - 插件只声明「阶段 / 状态 / 内容 / 动作」，不拥有布局、高度和可操作性。
 * - 宿主按 `phase` 决定两态：`user` = 可操作（固定高，header/body/footer），
 *   `agent` = 不可操作（矮状态条），`receipt` = 终态回执。
 * - `cardSeq` 由插件按 run 单调递增；动作 id 以 `:r<cardSeq>` 结尾，宿主在点击时
 *   校验它等于当前接受的卡版本——旧卡按钮自然 fail-closed。
 * - 本文件同时被 main / renderer 引用，必须保持无 Node/Electron 依赖。
 */
import type { MekaSubmitScope } from './mekaSubmitScope';
import { isMekaSubmitRunId } from './mekaSubmitCard';

export const MEKA_SUBMIT_FLOW_UI_KIND = 'meka-submit-flow';
export const MEKA_SUBMIT_FLOW_VERSION = 1;

export const MEKA_FLOW_MAX_ACTIONS = 8;
export const MEKA_FLOW_MAX_STAGE_TITLE = 80;
export const MEKA_FLOW_MAX_STATUS_TEXT = 160;
export const MEKA_FLOW_MAX_ACTION_LABEL = 80;
export const MEKA_FLOW_MAX_ACTION_TITLE = 160;
export const MEKA_FLOW_MAX_ACTION_PROMPT = 80;
export const MEKA_FLOW_MAX_CARD_SEQ = 1_000_000;
/** 持久化注释（桌面重启后只用来渲染墓碑/回执）的最大编码长度。 */
export const MEKA_FLOW_META_MAX_CHARS = 8192;

export type MekaFlowPhase = 'user' | 'agent' | 'receipt';
export type MekaFlowTone = 'neutral' | 'busy' | 'warning' | 'danger';
export type MekaFlowActionVariant = 'primary' | 'secondary' | 'danger' | 'quiet';
/** 原生 scope footer 动作的批量语义；不给时宿主按动作 id 的动词段兼容推断。 */
export type MekaFlowActionIntent = 'continue' | 'save' | 'back';
/**
 * footer 固定位：cancel 永远最左（红色），右侧依次 secondary（功能）→ advice（请 Agent
 * 给建议）→ back（上一步）→ primary（确定）。不给 role 时宿主按 variant/intent 兼容排序。
 */
export type MekaFlowActionRole = 'cancel' | 'secondary' | 'advice' | 'back' | 'primary';
export const MEKA_FLOW_MAX_CHOICES = 12;
export const MEKA_FLOW_MAX_CHOICE_LABEL = 120;
export const MEKA_FLOW_MAX_CHOICE_DETAIL = 200;
export const MEKA_FLOW_MAX_CHOICES_NOTE = 400;

export interface MekaFlowStage {
  /** 1-based 步序。 */
  index: number;
  total: number;
  title: string;
}

export interface MekaFlowStatus {
  text: string;
  tone?: MekaFlowTone;
  busy?: boolean;
}

export interface MekaFlowAction {
  id: string;
  label: string;
  variant?: MekaFlowActionVariant;
  disabled?: boolean;
  title?: string;
  /**
   * 点击后先弹宿主输入框（旧卡 `data-ghost-prompt` 的声明式等价物）。
   * 值是输入框占位文案；用户提交的文字随 card-action 的 `prompt` 回传插件。
   */
  prompt?: string;
  /**
   * 原生 scope 正文的批量语义。声明后宿主把该动作经 `scope.actions.batchAction`
   * 一次性派发 `{scopeToken, selection, intent}`；不声明时按动作 id 动词段兼容推断。
   */
  intent?: MekaFlowActionIntent;
  /**
   * 原生 choices 正文（multi）的确认动作：宿主把当前勾选的一次性放进 prompt
   * （JSON `{selected:[optionId...]}`）派发。single 模式不需要它。
   */
  selection?: boolean;
  /** single choices 的 footer 确定动作：宿主派发当前选中行的 `actionId`。 */
  choice?: boolean;
  role?: MekaFlowActionRole;
}

/** 原生候选列表：single 点行直接派发 option.actionId；multi 本地勾选后由 selection 动作确认。 */
export interface MekaFlowChoiceOption {
  id: string;
  label: string;
  detail?: string;
  disabled?: boolean;
  /** multi 的初始勾选态；single 忽略。 */
  selected?: boolean;
  /** single 模式必填：点这一行派发的动作 id（`:r<cardSeq>` 结尾，且在本卡 ui 中声明）。 */
  actionId?: string;
}

export interface MekaFlowChoices {
  mode: 'single' | 'multi';
  /** Agent 解读等一段说明，显示在候选列表上方（纯文本）。 */
  note?: string;
  options: MekaFlowChoiceOption[];
}

/**
 * 卡面正文。`html` 由插件提供（宿主已净化）并渲染在卡片唯一滚动区；
 * `scope` 是完整的文件清单，由宿主原生选择器渲染（不再经过 HTML 按钮）；
 * `choices` 是工单/评审人/评审方式等候选列表，同样由宿主原生渲染。
 */
export type MekaFlowBody =
  | { kind: 'html' }
  | ({ kind: 'scope' } & MekaSubmitScope)
  | ({ kind: 'choices' } & MekaFlowChoices);

export interface MekaFlowUi {
  kind: typeof MEKA_SUBMIT_FLOW_UI_KIND;
  complete: true;
  version: typeof MEKA_SUBMIT_FLOW_VERSION;
  runId: string;
  cardSeq: number;
  phase: MekaFlowPhase;
  stage?: MekaFlowStage;
  status?: MekaFlowStatus;
  actions: MekaFlowAction[];
  body: MekaFlowBody;
}

/** 宿主推给 renderer 的运行期视图（不含 body 明细；scope 经既有 IPC 读取）。 */
export interface MekaFlowView {
  runId: string;
  cardSeq: number;
  /** `r<cardSeq>`；插件在确认动作里回传同一个值。 */
  revision: string;
  phase: MekaFlowPhase;
  stage?: MekaFlowStage;
  status?: MekaFlowStatus;
  actions: MekaFlowAction[];
  bodyKind: 'html' | 'scope' | 'choices';
  /** choices 正文的候选与初始勾选（scope 仍走既有 IPC）。 */
  choices?: MekaFlowChoices;
  /** 工具调用已结束但流程未收口（重启/停止/超时）：只渲染不可操作的墓碑。 */
  suspended?: boolean;
}

/** 跟随卡片持久化的最小元数据（重启后渲染回执/墓碑，不含任何可执行动作）。 */
export interface MekaFlowMeta {
  v: typeof MEKA_SUBMIT_FLOW_VERSION;
  runId: string;
  seq: number;
  phase: MekaFlowPhase;
  stage?: MekaFlowStage;
  status?: MekaFlowStatus;
  bodyKind: 'html' | 'scope' | 'choices';
}

export function mekaFlowRevision(cardSeq: number): string {
  return 'r' + cardSeq;
}

const MEKA_FLOW_ACTION_RE = /^m[0-9a-f]{8}:[A-Za-z0-9_.:-]{1,96}:r([1-9][0-9]{0,6})$/;

/** 新流程动作 id：`m<token>:<verb>[:arg]:r<cardSeq>`。 */
export function isMekaFlowActionId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && MEKA_FLOW_ACTION_RE.test(value);
}

export function mekaFlowActionRevision(actionId: string): number | undefined {
  const match = MEKA_FLOW_ACTION_RE.exec(actionId);
  if (!match) return;
  const revision = Number(match[1]);
  return Number.isSafeInteger(revision) && revision > 0 && revision <= MEKA_FLOW_MAX_CARD_SEQ ? revision : undefined;
}

export function isMekaFlowActionCurrent(actionId: string, cardSeq: number): boolean {
  return mekaFlowActionRevision(actionId) === cardSeq;
}

function mekaFlowText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value === value.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
}

function mekaFlowObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isMekaFlowStage(value: unknown): value is MekaFlowStage {
  if (!mekaFlowObject(value)) return false;
  const { index, total, title } = value;
  return Number.isSafeInteger(index) && Number.isSafeInteger(total) &&
    (index as number) >= 1 && (total as number) >= (index as number) && (total as number) <= 999 &&
    mekaFlowText(title, MEKA_FLOW_MAX_STAGE_TITLE);
}

export function isMekaFlowStatus(value: unknown): value is MekaFlowStatus {
  if (!mekaFlowObject(value)) return false;
  const { text, tone, busy } = value;
  return mekaFlowText(text, MEKA_FLOW_MAX_STATUS_TEXT) &&
    (tone === undefined || tone === 'neutral' || tone === 'busy' || tone === 'warning' || tone === 'danger') &&
    (busy === undefined || typeof busy === 'boolean');
}

export function isMekaFlowAction(value: unknown, cardSeq: number): value is MekaFlowAction {
  if (!mekaFlowObject(value)) return false;
  const { id, label, variant, disabled, title, prompt, intent, selection, choice, role } = value;
  return isMekaFlowActionId(id) && isMekaFlowActionCurrent(id, cardSeq) &&
    mekaFlowText(label, MEKA_FLOW_MAX_ACTION_LABEL) &&
    (variant === undefined || variant === 'primary' || variant === 'secondary' ||
      variant === 'danger' || variant === 'quiet') &&
    (disabled === undefined || typeof disabled === 'boolean') &&
    (title === undefined || mekaFlowText(title, MEKA_FLOW_MAX_ACTION_TITLE)) &&
    (prompt === undefined || mekaFlowText(prompt, MEKA_FLOW_MAX_ACTION_PROMPT)) &&
    (intent === undefined || intent === 'continue' || intent === 'save' || intent === 'back') &&
    (selection === undefined || typeof selection === 'boolean') &&
    (choice === undefined || typeof choice === 'boolean') &&
    (role === undefined || role === 'cancel' || role === 'secondary' || role === 'advice' ||
      role === 'back' || role === 'primary');
}

const MEKA_FLOW_CHOICE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export function isMekaFlowChoiceOption(value: unknown, cardSeq: number): value is MekaFlowChoiceOption {
  if (!mekaFlowObject(value)) return false;
  const { id, label, detail, disabled, selected, actionId } = value;
  return typeof id === 'string' && MEKA_FLOW_CHOICE_ID_RE.test(id) &&
    mekaFlowText(label, MEKA_FLOW_MAX_CHOICE_LABEL) &&
    (detail === undefined || mekaFlowText(detail, MEKA_FLOW_MAX_CHOICE_DETAIL)) &&
    (disabled === undefined || typeof disabled === 'boolean') &&
    (selected === undefined || typeof selected === 'boolean') &&
    (actionId === undefined || (isMekaFlowActionId(actionId) && isMekaFlowActionCurrent(actionId, cardSeq)));
}

export function isMekaFlowChoices(value: unknown, cardSeq: number): value is MekaFlowChoices {
  if (!mekaFlowObject(value)) return false;
  const { mode, note, options } = value;
  if (mode !== 'single' && mode !== 'multi') return false;
  if (note !== undefined && !mekaFlowText(note, MEKA_FLOW_MAX_CHOICES_NOTE)) return false;
  if (!Array.isArray(options) || options.length < 1 || options.length > MEKA_FLOW_MAX_CHOICES) return false;
  const ids = new Set<string>();
  for (const option of options) {
    if (!isMekaFlowChoiceOption(option, cardSeq) || ids.has(option.id)) return false;
    if (mode === 'single' && !option.actionId) return false;
    ids.add(option.id);
  }
  return true;
}

export function isMekaFlowMeta(value: unknown): value is MekaFlowMeta {
  if (!mekaFlowObject(value)) return false;
  const { v, runId, seq, phase, stage, status, bodyKind } = value;
  return v === MEKA_SUBMIT_FLOW_VERSION && isMekaSubmitRunId(runId) &&
    Number.isSafeInteger(seq) && (seq as number) >= 1 && (seq as number) <= MEKA_FLOW_MAX_CARD_SEQ &&
    (phase === 'user' || phase === 'agent' || phase === 'receipt') &&
    (stage === undefined || isMekaFlowStage(stage)) &&
    (status === undefined || isMekaFlowStatus(status)) &&
    (bodyKind === 'html' || bodyKind === 'scope' || bodyKind === 'choices');
}

/* ── 持久化标记 ────────────────────────────────────────────────────────
 * 宿主在净化后追加 `<!--cindy:meka-flow:<base64url(JSON)>-->`，再追加既有的
 * `<!--cindy:meka-submit:...-->` 作为最外层标记（旧 renderer 的 `$` 锚点不变）。
 * 只存墓碑/回执需要的最小元数据，不存动作。
 */
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1]! : 0;
    const c = hasC ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >> 18) & 63]!;
    out += B64_ALPHABET[(triple >> 12) & 63]!;
    if (hasB) out += B64_ALPHABET[(triple >> 6) & 63]!;
    if (hasC) out += B64_ALPHABET[triple & 63]!;
  }
  return out;
}

function base64UrlDecode(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    const c0 = B64_ALPHABET.indexOf(text[i]!);
    const c1 = B64_ALPHABET.indexOf(text[i + 1] ?? 'A');
    const c2 = B64_ALPHABET.indexOf(text[i + 2] ?? 'A');
    const c3 = B64_ALPHABET.indexOf(text[i + 3] ?? 'A');
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    bytes.push((triple >> 16) & 0xff);
    if (i + 2 < text.length) bytes.push((triple >> 8) & 0xff);
    if (i + 3 < text.length) bytes.push(triple & 0xff);
  }
  return Uint8Array.from(bytes);
}

export function markMekaFlowMeta(html: string, meta: MekaFlowMeta): string {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  return `${html}<!--cindy:meka-flow:${base64UrlEncode(bytes)}-->`;
}

const MEKA_FLOW_META_AT_END =
  /<!--cindy:meka-flow:([A-Za-z0-9_-]{1,8192})--><!--cindy:meka-submit:(?:active|receipt):\d{1,16}:[\w.%]{1,384}-->$/;

export function readMekaFlowMeta(html: string): MekaFlowMeta | undefined {
  const match = MEKA_FLOW_META_AT_END.exec(html);
  if (!match) return;
  const bytes = base64UrlDecode(match[1]!);
  if (!bytes) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return;
  }
  return isMekaFlowMeta(parsed) ? parsed : undefined;
}

export function mekaFlowMetaOf(
  ui: Pick<MekaFlowUi, 'runId' | 'cardSeq' | 'phase' | 'stage' | 'status' | 'body'>,
): MekaFlowMeta {
  return {
    v: MEKA_SUBMIT_FLOW_VERSION,
    runId: ui.runId,
    seq: ui.cardSeq,
    phase: ui.phase,
    ...(ui.stage ? { stage: ui.stage } : {}),
    ...(ui.status ? { status: ui.status } : {}),
    bodyKind: ui.body.kind,
  };
}
