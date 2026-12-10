import {
  MEKA_FLOW_MAX_ACTIONS,
  MEKA_SUBMIT_FLOW_UI_KIND,
  MEKA_SUBMIT_FLOW_VERSION,
  isMekaFlowAction,
  isMekaFlowChoices,
  isMekaFlowStage,
  isMekaFlowStatus,
  mekaFlowRevision,
  type MekaFlowAction,
  type MekaFlowBody,
  type MekaFlowChoices,
  type MekaFlowPhase,
  type MekaFlowStage,
  type MekaFlowStatus,
  type MekaFlowUi,
  type MekaFlowView,
} from '../../shared/mekaSubmitFlow.js';
import { isMekaSubmitRunId } from '../../shared/mekaSubmitCard.js';
import type { MekaSubmitScope } from '../../shared/mekaSubmitScope.js';
import { parseMekaSubmitScope } from './mekaSubmitScope.js';

export interface ParsedMekaFlow {
  ui: MekaFlowUi;
  actions: MekaFlowAction[];
  allowedActionIds: ReadonlySet<string>;
  bodyKind: 'html' | 'scope' | 'choices';
  scope?: MekaSubmitScope;
  choices?: MekaFlowChoices;
}

function mekaFlowObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mekaFlowPhase(value: unknown): value is MekaFlowPhase {
  return value === 'user' || value === 'agent' || value === 'receipt';
}

export function parseMekaFlowUi(value: unknown): ParsedMekaFlow | undefined {
  if (!mekaFlowObject(value)) return;
  if (value.kind !== MEKA_SUBMIT_FLOW_UI_KIND || value.complete !== true ||
      value.version !== MEKA_SUBMIT_FLOW_VERSION) return;
  const runId = value.runId;
  if (!isMekaSubmitRunId(runId)) return;
  const cardSeq = value.cardSeq;
  if (!Number.isSafeInteger(cardSeq) || (cardSeq as number) < 1) return;
  const phase = value.phase;
  if (!mekaFlowPhase(phase)) return;
  const stage: MekaFlowStage | undefined = value.stage === undefined
    ? undefined : isMekaFlowStage(value.stage) ? value.stage : undefined;
  if (value.stage !== undefined && !stage) return;
  const status: MekaFlowStatus | undefined = value.status === undefined
    ? undefined : isMekaFlowStatus(value.status) ? value.status : undefined;
  if (value.status !== undefined && !status) return;

  const rawActions: unknown = value.actions === undefined ? [] : value.actions;
  if (!Array.isArray(rawActions) || rawActions.length > MEKA_FLOW_MAX_ACTIONS) return;
  const actions: MekaFlowAction[] = [];
  const actionIds = new Set<string>();
  for (const raw of rawActions) {
    if (!isMekaFlowAction(raw, cardSeq as number) || actionIds.has(raw.id)) return;
    actionIds.add(raw.id);
    actions.push({
      id: raw.id,
      label: raw.label,
      ...(raw.variant ? { variant: raw.variant } : {}),
      ...(raw.disabled ? { disabled: true } : {}),
      ...(raw.title ? { title: raw.title } : {}),
      ...(raw.prompt ? { prompt: raw.prompt } : {}),
      ...(raw.intent ? { intent: raw.intent } : {}),
      ...(raw.selection ? { selection: true } : {}),
      ...(raw.choice ? { choice: true } : {}),
      ...(raw.role ? { role: raw.role } : {}),
    });
  }
  if (phase === 'user' ? actions.length === 0 : actions.length > 0) return;

  const rawBody = value.body;
  if (!mekaFlowObject(rawBody)) return;
  let body: MekaFlowBody;
  let scope: MekaSubmitScope | undefined;
  let choices: MekaFlowChoices | undefined;
  if (rawBody.kind === 'html') {
    body = { kind: 'html' };
  } else if (rawBody.kind === 'scope') {
    if (phase !== 'user') return;
    scope = parseMekaSubmitScope({ ...rawBody, kind: 'meka-submit-scope', complete: true }, '', actionIds);
    if (!scope) return;
    body = { kind: 'scope', ...scope };
  } else if (rawBody.kind === 'choices') {
    if (phase !== 'user' || !isMekaFlowChoices(rawBody, cardSeq as number)) return;
    choices = {
      mode: rawBody.mode,
      ...(rawBody.note ? { note: rawBody.note } : {}),
      options: rawBody.options.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.detail ? { detail: option.detail } : {}),
        ...(option.disabled ? { disabled: true } : {}),
        ...(option.selected ? { selected: true } : {}),
        ...(option.actionId ? { actionId: option.actionId } : {}),
      })),
    };
    if (choices.mode === 'single' && choices.options.some((option) => !option.actionId)) return;
    for (const option of choices.options) {
      if (option.actionId) actionIds.add(option.actionId);
    }
    body = { kind: 'choices', ...choices };
  } else {
    return;
  }

  const ui: MekaFlowUi = {
    kind: MEKA_SUBMIT_FLOW_UI_KIND,
    complete: true,
    version: MEKA_SUBMIT_FLOW_VERSION,
    runId,
    cardSeq: cardSeq as number,
    phase,
    ...(stage ? { stage } : {}),
    ...(status ? { status } : {}),
    actions,
    body,
  };
  return {
    ui, actions, allowedActionIds: actionIds, bodyKind: body.kind,
    ...(scope ? { scope } : {}),
    ...(choices ? { choices } : {}),
  };
}

export function mekaFlowViewOf(ui: MekaFlowUi, options: { suspended?: boolean } = {}): MekaFlowView {
  return {
    runId: ui.runId,
    cardSeq: ui.cardSeq,
    revision: mekaFlowRevision(ui.cardSeq),
    phase: options.suspended ? 'agent' : ui.phase,
    ...(ui.stage ? { stage: ui.stage } : {}),
    ...(ui.status ? { status: ui.status } : {}),
    actions: options.suspended ? [] : ui.actions,
    bodyKind: ui.body.kind,
    ...(ui.body.kind === 'choices' && !options.suspended ? {
      choices: {
        mode: ui.body.mode,
        ...(ui.body.note ? { note: ui.body.note } : {}),
        options: ui.body.options.map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.detail ? { detail: option.detail } : {}),
          ...(option.disabled ? { disabled: true } : {}),
          ...(option.selected ? { selected: true } : {}),
          ...(option.actionId ? { actionId: option.actionId } : {}),
        })),
      },
    } : {}),
    ...(options.suspended ? { suspended: true } : {}),
  };
}
