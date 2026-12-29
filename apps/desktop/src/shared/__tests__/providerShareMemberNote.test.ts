import { describe, expect, it } from 'vitest';
import {
  normalizeProviderShareMemberNote,
  providerShareMemberName,
  sanitizeDisplayProviderShareMemberNote,
} from '../providerShareMemberNote.js';

describe('providerShareMemberNote display sanitization', () => {
  it('strips legacy PSB: prefix, hides same-name PSB notes, and preserves manual notes', () => {
    expect(sanitizeDisplayProviderShareMemberNote(null, 'Alice')).toBeNull();
    expect(sanitizeDisplayProviderShareMemberNote(undefined, 'Alice')).toBeNull();
    expect(sanitizeDisplayProviderShareMemberNote('   ', 'Alice')).toBeNull();

    expect(sanitizeDisplayProviderShareMemberNote('PSB:顾超', 'GuChao')).toBe('顾超');
    expect(sanitizeDisplayProviderShareMemberNote('  PSB: 顾超  ', 'GuChao')).toBe('顾超');
    expect(sanitizeDisplayProviderShareMemberNote('PSB:Alice', 'Alice')).toBeNull();
    expect(sanitizeDisplayProviderShareMemberNote('PSB:Alice', '  Alice  ')).toBeNull();
    expect(sanitizeDisplayProviderShareMemberNote('PSB:', 'Alice')).toBeNull();
    expect(sanitizeDisplayProviderShareMemberNote('PSB:   ', 'Alice')).toBeNull();

    expect(sanitizeDisplayProviderShareMemberNote('Alice', 'Alice')).toBe('Alice');
    expect(sanitizeDisplayProviderShareMemberNote('顾超（客户端）', 'GuChao')).toBe('顾超（客户端）');
    expect(sanitizeDisplayProviderShareMemberNote('  Manual Note  ', 'GuChao')).toBe('Manual Note');
  });

  it('computes display name via sanitized note and keeps normalizeProviderShareMemberNote unchanged', () => {
    expect(providerShareMemberName({ displayName: 'GuChao', note: 'PSB:顾超' })).toBe('顾超');
    expect(providerShareMemberName({ displayName: 'Alice', note: 'PSB:Alice' })).toBe('Alice');
    expect(providerShareMemberName({ displayName: 'Alice', note: 'PSB:' })).toBe('Alice');
    expect(providerShareMemberName({ displayName: 'GuChao', note: '顾超（研发）' })).toBe('顾超（研发）');
    expect(normalizeProviderShareMemberNote('  PSB:Alice\n')).toBe('PSB:Alice');
  });
});
