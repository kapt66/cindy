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
