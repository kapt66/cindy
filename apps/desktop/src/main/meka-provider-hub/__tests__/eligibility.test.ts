import { describe, expect, it } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import { extractProviderHubModels } from '../eligibility.js';

function makeProvider(models: ProviderView['models']): ProviderView {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    source: 'builtin',
    agents: ['claude-code', 'codex', 'pi'],
    auth: { method: 'apiKey' },
    routing: {
      'claude-code': { upstream: 'https://api.anthropic.com', authStrategy: 'api-key-header' },
      codex: { upstream: 'https://api.anthropic.com', authStrategy: 'api-key-header' },
      pi: { upstream: 'https://api.anthropic.com', authStrategy: 'api-key-header' },
    },
    models,
    connected: true,
    remoteInvocationEnabled: true,
  };
}

describe('extractProviderHubModels disabled filtering', () => {
  it('excludes models marked disabled === true across all agents', () => {
    const provider = makeProvider({
      'claude-code': [
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          contextWindow: 200_000,
          efforts: ['low', 'high'],
          defaultEffort: 'high',
        },
        {
          id: 'claude-opus-4-disabled',
          name: 'Claude Opus 4 Disabled',
          contextWindow: 200_000,
          efforts: ['high'],
          defaultEffort: 'high',
          disabled: true,
        },
      ],
      pi: [
        {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          contextWindow: 200_000,
          efforts: ['high'],
          defaultEffort: 'high',
          disabled: true,
        },
        {
          id: 'claude-haiku-4-5',
          name: 'Claude Haiku 4.5',
          contextWindow: 200_000,
          efforts: [],
          defaultEffort: null,
          disabled: false,
        },
      ],
    });

    const extracted = extractProviderHubModels(provider);
    expect(extracted.map((item) => item.modelKey)).toEqual([
      'claude-haiku-4-5',
      'claude-sonnet-4-5',
    ]);
    const sonnet = extracted.find((item) => item.modelKey === 'claude-sonnet-4-5');
    expect(sonnet?.agents['claude-code']?.wireModelId).toBe('claude-sonnet-4-5');
    expect(sonnet?.agents.pi).toBeUndefined();
  });
});

describe('extractProviderHubModels contextWindowOverride precedence', () => {
  it('prefers positive safe integer contextWindowOverride over default contextWindow', () => {
    const provider = makeProvider({
      codex: [
        {
          id: 'gpt-6.3-astra',
          name: 'GPT-6.3 Astra',
          contextWindow: 272_000,
          contextWindowOverride: 872_000,
          efforts: ['high'],
          defaultEffort: 'high',
        },
      ],
    });

    const extracted = extractProviderHubModels(provider);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.agents.codex?.contextWindow).toBe(872_000);
  });

  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 872_000.5])(
    'falls back to contextWindow when contextWindowOverride is %s',
    (invalidOverride) => {
      const provider = makeProvider({
        codex: [
          {
            id: 'gpt-6.3-astra',
            name: 'GPT-6.3 Astra',
            contextWindow: 272_000,
            ...(invalidOverride !== undefined ? { contextWindowOverride: invalidOverride } : {}),
            efforts: ['high'],
            defaultEffort: 'high',
          },
        ],
      });

      const extracted = extractProviderHubModels(provider);
      expect(extracted).toHaveLength(1);
      expect(extracted[0]?.agents.codex?.contextWindow).toBe(272_000);
    },
  );
});
