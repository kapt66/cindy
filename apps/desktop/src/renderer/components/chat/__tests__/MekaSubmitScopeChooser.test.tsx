// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetGhostCardStoreForTest, ingestCardPush } from '@/cindy-brain/ghostCardStore';
import { markMekaSubmitCard } from '../../../../shared/mekaSubmitCard';
import type { MekaSubmitScope } from '../../../../shared/mekaSubmitScope';
import { MekaSubmitComposerCard } from '../MekaSubmitComposerCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; path?: string }) => key +
      (options?.count === undefined ? '' : ':' + options.count) + (options?.path === undefined ? '' : ':' + options.path),
  }),
}));

vi.mock('../GhostToolCard', () => ({ GhostToolCard: () => <div>HTML fallback</div> }));

const mekaScope: MekaSubmitScope = {
  scopeToken: 'test-token',
  targetLabel: 'Repository',
  files: [
    { id: 'one', path: 'different/Hidden.cpp', selected: true, suggested: false },
    { id: 'two', path: 'nested/Shown.cpp', selected: false, suggested: true },
    { id: 'three', path: 'nested/Another.cpp', selected: false, suggested: true },
    { id: 'four', path: 'other/Outside.cpp', selected: false, suggested: false },
  ],
  actions: { batchAction: 'm:fl:batch', back: 'm:bk', skip: 'm:fl:skip', cancel: 'm:cancel' },
};

function pushMekaScopeCard(callId = 'call', startedAt = 1) {
  ingestCardPush({
    callId, ghostId: 'meka-submit', sessionId: 'task', toolUseId: null, height: 150,
    html: markMekaSubmitCard('<button data-ghost-action="m:fl:batch">Fallback</button>', { runId: callId, startedAt, phase: 'active' }),
  });
}

function mockMekaScopeApi(scope: MekaSubmitScope | null, ok = true) {
  const dispatch = vi.fn(async () => ({ ok }));
  const getMekaSubmitScope = vi.fn(async () => scope);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { ghosts: { onCardUpdated: () => () => {}, getMekaSubmitScope, dispatchCardAction: dispatch } },
  });
  return { dispatch, getMekaSubmitScope };
}

async function renderMekaScope() {
  await act(async () => { render(<MekaSubmitComposerCard sessionId="task" />); });
}

afterEach(() => {
  cleanup();
  __resetGhostCardStoreForTest();
  Reflect.deleteProperty(window, 'electronAPI');
});

describe('Meka native scope in the composer', () => {
  it('starts flat for a small scope and keeps path-filtered choices when switching to folders', async () => {
    const { dispatch, getMekaSubmitScope } = mockMekaScopeApi(mekaScope);
    pushMekaScopeCard();
    await renderMekaScope();
    expect(getMekaSubmitScope).toHaveBeenCalledExactlyOnceWith('task', 'call');
    expect(screen.getByRole('button', { name: 'mekaSubmitScope.flat' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('checkbox', { name: 'different/Hidden.cpp' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NESTED/' } });
    expect(screen.queryByRole('checkbox', { name: 'different/Hidden.cpp' })).toBeNull();
    expect(screen.getByTitle('mekaSubmitScope.repoPath:nested/Shown.cpp').textContent).toContain('Shown.cpp');
    // 「建议」文件进入卡片时默认勾选；手动取消后保持取消。
    expect((screen.getByRole('checkbox', { name: 'nested/Shown.cpp' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'nested/Shown.cpp' }));
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.folders' }));
    expect(screen.getByRole('button', { name: 'mekaSubmitScope.toggleFolder:nested' }).getAttribute('aria-expanded')).toBe('true');
    expect((screen.getByRole('checkbox', { name: 'nested/Shown.cpp' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.selectShown:2' }));
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.selected' }));
    expect(screen.getAllByRole('checkbox', { name: /^nested\// })).toHaveLength(2);
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => {
      const next = screen.getByRole('button', { name: 'mekaSubmitScope.continue' });
      fireEvent.click(next);
      fireEvent.click(next);
    });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('call', 'm:fl:batch',
      JSON.stringify({ scopeToken: 'test-token', selection: '1110', intent: 'continue' }));
  });

  it('keeps the original large-scope folder layout while filtering and only batch-toggles matching deep descendants', async () => {
    const mekaSharedPath = ['Source', ...Array.from({ length: 32 }, (_, index) => 'Level-' + index)].join('/');
    const mekaFiles = Array.from({ length: 80 }, (_, index) => ({
      id: String(index), path: `${mekaSharedPath}/${index < 8 ? 'Shown' : 'Hidden'}/${index}.uasset`,
      selected: index === 0, suggested: false,
    }));
    const { dispatch } = mockMekaScopeApi({ ...mekaScope, files: mekaFiles });
    pushMekaScopeCard();
    await renderMekaScope();
    const rootFolder = () => screen.getByRole('checkbox', { name: 'mekaSubmitScope.toggleFolderFiles:Source' });
    const rootExpansion = () => screen.getByRole('button', { name: 'mekaSubmitScope.toggleFolder:Source' });
    expect(rootExpansion().getAttribute('aria-expanded')).toBe('false');
    expect(rootFolder().getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(rootFolder());
    expect((rootFolder() as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '/Shown/' } });
    expect(screen.getByRole('button', { name: 'mekaSubmitScope.folders' }).getAttribute('aria-pressed')).toBe('true');
    expect(rootExpansion().getAttribute('aria-expanded')).toBe('true');
    const mekaParentIndent = Number.parseFloat(screen.getByRole('button', {
      name: 'mekaSubmitScope.toggleFolder:' + mekaSharedPath,
    }).parentElement!.style.paddingInlineStart);
    const mekaChildIndent = Number.parseFloat(screen.getByRole('button', {
      name: 'mekaSubmitScope.toggleFolder:' + mekaSharedPath + '/Shown',
    }).parentElement!.style.paddingInlineStart);
    const mekaFileIndent = Number.parseFloat(screen.getByRole('checkbox', {
      name: mekaFiles[0].path,
    }).parentElement!.style.paddingInlineStart);
    expect(mekaChildIndent).toBeGreaterThan(mekaParentIndent);
    expect(mekaFileIndent - mekaChildIndent).toBe(mekaChildIndent - mekaParentIndent);
    expect(screen.queryByRole('checkbox', { name: mekaFiles[8].path })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'mekaSubmitScope.toggleMatchingFiles:Source' }));
    fireEvent.click(screen.getByRole('checkbox', { name: mekaFiles[0].path }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(rootExpansion().getAttribute('aria-expanded')).toBe('false');
    expect(rootFolder().getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.flat' }));
    expect((screen.getByRole('checkbox', { name: mekaFiles[8].path }) as HTMLInputElement).checked).toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.continue' })); });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('call', 'm:fl:batch', JSON.stringify({
      scopeToken: 'test-token', selection: '1' + '0'.repeat(7) + '1'.repeat(72), intent: 'continue',
    }));
  });

  it('preserves the draft and shows failure if the card dispatcher rejects the action', async () => {
    const { dispatch } = mockMekaScopeApi(mekaScope, false);
    pushMekaScopeCard();
    await renderMekaScope();
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.useSuggested' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.back' })); });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('call', 'm:fl:batch',
      JSON.stringify({ scopeToken: 'test-token', selection: '0110', intent: 'back' }));
    expect(screen.getByRole('alert').textContent).toContain('mekaSubmitScope.failed');
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.flat' }));
    expect((screen.getByRole('checkbox', { name: 'nested/Shown.cpp' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.useCard' }));
    expect(screen.getByText('HTML fallback')).toBeTruthy();
  });

  it('does not deliver an event from a chooser that was replaced by a newer card', async () => {
    const { dispatch } = mockMekaScopeApi(mekaScope);
    pushMekaScopeCard();
    await renderMekaScope();
    const previous = screen.getByRole('button', { name: 'mekaSubmitScope.save' });
    await act(async () => {
      pushMekaScopeCard('new-call', 2);
      fireEvent.click(previous);
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('withdraws the same run’s old file form while working and ignores a late native scope response', async () => {
    const { dispatch, getMekaSubmitScope } = mockMekaScopeApi(mekaScope);
    const mekaPush = (html: string, state: 'working' | 'done') => ingestCardPush({
      callId: 'call', ghostId: 'meka-submit', sessionId: 'task', toolUseId: null, height: 150, state,
      html: markMekaSubmitCard(html, { runId: 'call', startedAt: 1, phase: 'active' }),
    });
    mekaPush('<button data-ghost-action="m:fl:batch">Choose</button>', 'done');
    await renderMekaScope();
    const oldSave = screen.getByRole('button', { name: 'mekaSubmitScope.save' });
    let mekaResolveScope: (value: MekaSubmitScope) => void = () => {};
    getMekaSubmitScope.mockReturnValueOnce(new Promise(resolve => { mekaResolveScope = resolve; }));
    await act(async () => {
      mekaPush('<button data-ghost-action="m:fl:batch">Choose again</button>', 'done');
      fireEvent.click(oldSave);
    });
    const mekaOldFallback = screen.getByText('HTML fallback');
    await act(async () => {
      mekaPush('<section><header>Working</header><div>Analysis</div><footer></footer></section>', 'working');
    });
    expect(screen.getByText('HTML fallback')).not.toBe(mekaOldFallback);
    expect(getMekaSubmitScope).toHaveBeenCalledTimes(2);
    await act(async () => mekaResolveScope(mekaScope));
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'mekaSubmitScope.useChooser' })).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => {
      mekaPush('<section><header>Prepared</header><div>Handover</div><footer></footer></section>', 'done');
    });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(getMekaSubmitScope).toHaveBeenCalledTimes(2);
    await act(async () => {
      mekaPush('<button data-ghost-action="m:fl:batch">Choose returned files</button>', 'done');
    });
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect(getMekaSubmitScope).toHaveBeenCalledTimes(3);
  });

  it('keeps the interactive HTML when no local native scope is available', async () => {
    mockMekaScopeApi(null);
    pushMekaScopeCard();
    await renderMekaScope();
    expect(screen.getByText('HTML fallback')).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it.each(['C:/workspace/nested/Shown.cpp', '/workspace/nested/Shown.cpp', '//depot/workspace/nested/Shown.cpp'])(
    'keeps the original HTML rather than guessing a repository root for %s', async path => {
      const { dispatch } = mockMekaScopeApi({
        ...mekaScope, files: [...mekaScope.files, { ...mekaScope.files[1], id: 'legacy', path }],
      });
      pushMekaScopeCard();
      await renderMekaScope();
      expect(screen.getByText('HTML fallback')).toBeTruthy();
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(screen.queryByRole('button', { name: 'mekaSubmitScope.useChooser' })).toBeNull();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['mekaSubmitScope.skip', 'm:fl:skip'],
    ['mekaSubmitScope.cancel', 'm:cancel'],
  ])('dispatches %s through the original action without saving a draft', async (label, action) => {
    const { dispatch } = mockMekaScopeApi(mekaScope);
    pushMekaScopeCard();
    await renderMekaScope();
    fireEvent.click(screen.getByRole('button', { name: 'mekaSubmitScope.clear' }));
    expect((screen.getByRole('button', { name: 'mekaSubmitScope.continue' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })); });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('call', action);
  });
});
