import { isTerminalAgentErrorEvent, type AgentEvent } from '@cindy/maker-core';
import type { RegionalMoney } from '../../../shared/regionalMoney.js';
import type { PluginEnginePrefs } from '../../maker-host/plugin-engine-prefs-store.js';
import { readPluginEnginePrefs } from '../../maker-host/plugin-engine-prefs-store.js';
import { resolvePluginEngineModelPrice } from '../../usage/pluginEngineModelPrice.js';
import { computePriceQuoteTurnMoney } from '../../usage/turnCostCalculator.js';
import type { SharedTurnValue } from '../sharedTurnValue.js';

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function referenceValue(raw: unknown, tokens: number[]): RegionalMoney | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const price = raw as Record<string, unknown>;
  if (price.currency !== 'USD' && price.currency !== 'CNY') return undefined;
  const rates = [price.inputPerMtok, price.outputPerMtok, price.cacheReadPerMtok, price.cacheWritePerMtok];
  let amount = 0;
  for (const [index, count] of tokens.entries()) {
    if (count === 0) continue;
    const rate = rates[index];
    if (!isTokenCount(rate)) return undefined;
    amount += (count / 1_000_000) * rate;
  }
  if (!Number.isFinite(amount)) return undefined;
  return {
    amount,
    currency: price.currency,
    approximate: true,
    kind: 'value-estimate',
    estimateReasons: ['reference-price'],
  };
}

interface ParsedAcpPart {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  usagePrice?: unknown;
}

function parseAcpPart(raw: unknown): ParsedAcpPart | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const data = raw as { usage?: Record<string, unknown>; usageModel?: unknown; usagePrice?: unknown };
  if (!data.usage) return undefined;
  const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } = data.usage;
  if (
    !isTokenCount(inputTokens) ||
    !isTokenCount(outputTokens) ||
    !isTokenCount(cacheReadTokens) ||
    !isTokenCount(cacheCreationTokens)
  ) {
    return undefined;
  }
  const model = typeof data.usageModel === 'string' ? data.usageModel.trim() : '';
  return {
    model: model || 'unknown',
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens: cacheCreationTokens,
    usagePrice: data.usagePrice,
  };
}

/**
 * Estimates the value of a shared ACP plugin turn on the host computer using the host's
 * configured plugin model prices (falling back to any plugin-reported `usagePrice`).
 */
export function sharedAcpTurnValue(
  providerId: string | null | undefined,
  event: AgentEvent,
  readPrefs: (key: string) => PluginEnginePrefs = readPluginEnginePrefs,
): SharedTurnValue | undefined {
  if (
    (!isTerminalAgentErrorEvent(event) && event.type !== 'done') ||
    event.turnScope === 'background' ||
    event.agentMeta?.parentUuid
  ) {
    return undefined;
  }
  const data = event.data as { type?: unknown; usageParts?: unknown } | null | undefined;
  if (data?.type !== 'acp/prompt_end') return undefined;
  const total = parseAcpPart(data);
  if (!total) return undefined;
  let parts = [total];
  if (Array.isArray(data.usageParts) && data.usageParts.length >= 2) {
    const parsed = data.usageParts.map(parseAcpPart);
    if (
      parsed.every((part): part is ParsedAcpPart => Boolean(part)) &&
      (['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreateTokens'] as const).every(
        (key) => parsed.reduce((sum, part) => sum + part[key], 0) === total[key],
      )
    ) {
      parts = parsed;
    }
  }
  let summed: SharedTurnValue | undefined;
  for (const part of parts) {
    const tokens = {
      inputTokens: part.inputTokens,
      outputTokens: part.outputTokens,
      cacheReadTokens: part.cacheReadTokens,
      cacheCreateTokens: part.cacheCreateTokens,
    };
    const configured = part.model !== 'unknown'
      ? resolvePluginEngineModelPrice(providerId, part.model, readPrefs)
      : undefined;
    const money =
      (configured ? computePriceQuoteTurnMoney(tokens, configured) : null) ??
      (part.model !== 'unknown'
        ? referenceValue(part.usagePrice, [
            part.inputTokens,
            part.outputTokens,
            part.cacheReadTokens,
            part.cacheCreateTokens,
          ])
        : undefined);
    if (!money || money.kind !== 'value-estimate') return undefined;
    if (summed && summed.currency !== money.currency) return undefined;
    summed = { amount: (summed?.amount ?? 0) + money.amount, currency: money.currency };
  }
  return summed && Number.isFinite(summed.amount) && summed.amount > 0 ? summed : undefined;
}
