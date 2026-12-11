import { afterEach, describe, expect, it, vi } from 'vitest';

import { P4_REVERT_PREFERENCE_KEY, readP4RevertPreference, writeP4RevertPreference } from '../p4RevertPreference';

function mockStorage(value: string | null) {
  const storage = {
    getItem: vi.fn(() => value),
    setItem: vi.fn((_key: string, next: string) => { value = next; }),
  };
  vi.stubGlobal('localStorage', storage);
  return storage;
}

afterEach(() => vi.unstubAllGlobals());

describe('local P4 revert preference', () => {
  it.each([null, 'true', 'invalid'])('defaults to enabled for %s', (value) => {
    const storage = mockStorage(value);
    expect(readP4RevertPreference()).toBe(true);
    expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(P4_REVERT_PREFERENCE_KEY);
  });

  it('round-trips explicit boolean values under one key', () => {
    const storage = mockStorage(null);
    writeP4RevertPreference(false);
    expect(readP4RevertPreference()).toBe(false);
    writeP4RevertPreference(true);
    expect(readP4RevertPreference()).toBe(true);
    expect(storage.setItem.mock.calls).toEqual([[P4_REVERT_PREFERENCE_KEY, 'false'], [P4_REVERT_PREFERENCE_KEY, 'true']]);
  });

  it('uses the default when storage is inaccessible and tolerates write failure', () => {
    const storage = mockStorage(null);
    storage.getItem.mockImplementation(() => { throw new Error('blocked'); });
    storage.setItem.mockImplementation(() => { throw new Error('blocked'); });
    expect(readP4RevertPreference()).toBe(true);
    expect(() => writeP4RevertPreference(false)).not.toThrow();
  });
});
