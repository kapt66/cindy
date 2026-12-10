import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@cindy/maker-core';
import { resolvePluginEngineModelPrice } from '../pluginEngineModelPrice.js';
import { sharedAcpTurnValue } from '../../remote-agent/host/sharedAcpTurnValue.js';
import { acceptSharedTurnValue, sharedTurnReceipt } from '../../remote-agent/sharedTurnValue.js';
import type { PluginEnginePrefs } from '../../maker-host/plugin-engine-prefs-store.js';

describe('pluginEngineModelPrice & sharedAcpTurnValue', () => {
  const prefsByKey = (map: Record<string, PluginEnginePrefs>) => (key: string): PluginEnginePrefs => map[key] ?? {};

  it('resolves exact, normalized, and taken-out account fallback prices, while ignoring host-routed engines', () => {
    const read = prefsByKey({
      'antigravity:agy': {
        modelPrices: {
          'gemini-4-neon': { currency: 'USD', inputPerMtok: 2, outputPerMtok: 10, cacheReadPerMtok: 0.2 },
        },
      },
      'antigravity:agy~sub12345': {
        modelPrices: {
          'gemini-4-hydrogen': { currency: 'CNY', inputPerMtok: 5, outputPerMtok: 20 },
        },
      },
    });

    expect(resolvePluginEngineModelPrice('acp-plugin:antigravity:agy', 'gemini-4-neon', read)).toMatchObject({
      providerId: 'acp-plugin:antigravity:agy',
      modelId: 'gemini-4-neon',
      currency: 'USD',
      source: 'user-override',
      inputPerMtok: 2,
      outputPerMtok: 10,
      cacheReadPerMtok: 0.2,
    });
    expect(resolvePluginEngineModelPrice('acp-plugin:antigravity:agy~sub12345', 'gemini-4-hydrogen', read)).toMatchObject({
      currency: 'CNY',
      inputPerMtok: 5,
      outputPerMtok: 20,
    });
    expect(resolvePluginEngineModelPrice('acp-plugin:antigravity:agy~sub12345', 'gemini-4-neon', read)).toMatchObject({
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 10,
    });
    expect(resolvePluginEngineModelPrice('acp-plugin:antigravity:agy@openai', 'gemini-4-neon', read)).toBeUndefined();
    expect(resolvePluginEngineModelPrice('openai', 'gemini-4-neon', read)).toBeUndefined();
  });

  it('computes sharedAcpTurnValue from host configured prices and falls back to plugin usagePrice', () => {
    const read = prefsByKey({
      'antigravity:agy': {
        modelPrices: {
          'gemini-4-neon': { currency: 'USD', inputPerMtok: 2, outputPerMtok: 10, cacheReadPerMtok: 0.5 },
        },
      },
    });
    const doneEvent: AgentEvent = {
      type: 'done',
      data: {
        type: 'acp/prompt_end',
        usageModel: 'gemini-4-neon',
        usage: { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 2_000_000, cacheCreationTokens: 0 },
      },
    };
    expect(sharedAcpTurnValue('acp-plugin:antigravity:agy', doneEvent, read)).toEqual({
      amount: 4,
      currency: 'USD',
    });

    const multiPart: AgentEvent = {
      type: 'done',
      data: {
        type: 'acp/prompt_end',
        usageModel: 'gemini-4-neon',
        usage: { inputTokens: 2_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
        usageParts: [
          {
            usageModel: 'gemini-4-neon',
            usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          },
          {
            usageModel: 'other-model',
            usagePrice: { currency: 'USD', inputPerMtok: 3, outputPerMtok: 6 },
            usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          },
        ],
      },
    };
    expect(sharedAcpTurnValue('acp-plugin:antigravity:agy', multiPart, read)).toEqual({
      amount: 5,
      currency: 'USD',
    });

    const mixedCurrency: AgentEvent = {
      type: 'done',
      data: {
        type: 'acp/prompt_end',
        usageModel: 'gemini-4-neon',
        usage: { inputTokens: 2_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
        usageParts: [
          {
            usageModel: 'gemini-4-neon',
            usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          },
          {
            usageModel: 'other-model',
            usagePrice: { currency: 'CNY', inputPerMtok: 7 },
            usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          },
        ],
      },
    };
    expect(sharedAcpTurnValue('acp-plugin:antigravity:agy', mixedCurrency, read)).toBeUndefined();

    expect(
      sharedAcpTurnValue('acp-plugin:antigravity:agy', { ...doneEvent, turnScope: 'background' }, read),
    ).toBeUndefined();
  });

  it('binds sharedTurnValue on ACP prompt_end events for authenticated guest sessions', () => {
    const raw: AgentEvent = {
      type: 'done',
      data: {
        type: 'acp/prompt_end',
        sharedTurnValue: { amount: 0.42, currency: 'USD' },
      },
    };
    expect(sharedTurnReceipt(raw, 'sess-1', 'share:s1')).toBeUndefined();
    const accepted = acceptSharedTurnValue(raw, 'sess-1', 'share:s1');
    expect(sharedTurnReceipt(accepted, 'sess-1', 'share:s1')?.money).toMatchObject({
      amount: 0.42,
      currency: 'USD',
      kind: 'value-estimate',
      approximate: true,
    });
    expect(sharedTurnReceipt(accepted, 'sess-2', 'share:s1')).toBeUndefined();
  });
});
