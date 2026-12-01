import { describe, expect, it } from 'vitest';
import { getMekaSubmitScopeDefaultLayout, getMekaSubmitScopeTreeIndent } from '../mekaSubmitScopeLayout';

describe('Meka submit scope layout', () => {
  it('switches the default from flat to folders after twelve files', () => {
    expect(getMekaSubmitScopeDefaultLayout(12)).toBe('flat');
    expect(getMekaSubmitScopeDefaultLayout(13)).toBe('folders');
  });

  it('keeps indent at or above the row baseline', () => {
    expect(getMekaSubmitScopeTreeIndent(0)).toBe(0);
    expect(getMekaSubmitScopeTreeIndent(-1)).toBe(0);
  });

  it('continues adding a full indent level beyond depth five', () => {
    const mekaIndentStep = getMekaSubmitScopeTreeIndent(1);
    expect(mekaIndentStep).toBeGreaterThan(0);
    expect(getMekaSubmitScopeTreeIndent(6) - getMekaSubmitScopeTreeIndent(5)).toBe(mekaIndentStep);
    expect(getMekaSubmitScopeTreeIndent(7) - getMekaSubmitScopeTreeIndent(6)).toBe(mekaIndentStep);
  });
});
