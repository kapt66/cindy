// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MekaLocalWorkspaceVcs } from '../MekaLocalWorkspaceVcs';

vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (value: string) => value }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('automatically reads the visible task through the local bridge without a write or refresh button', async () => {
  const read = vi.fn(async () => ({ kind: 'snapshot', p4Coverage: 'opened-only', snapshot: {
    repositories: [{ id: 'git-root', kind: 'git', label: 'Git', relPath: '.', rootCheckout: true, available: true }],
    snapshots: [{ repositoryId: 'git-root', scannedAt: new Date().toISOString(), total: 1, truncated: false,
      changes: [{ path: 'vendor/sub', action: 'mekaStagedModified', code: 'MM' }] }],
    filesSupported: false, verifiedGitRevert: false,
  } }));
  vi.stubGlobal('electronAPI', { readMekaLocalWorkspaceVcs: read });
  const target = { sessionId: 'local-task', projectId: 'local-project', directory: 'C:/fixture' };
  const { rerender } = render(<MekaLocalWorkspaceVcs target={target} visible={false} />);
  await act(async () => undefined);
  expect(read).not.toHaveBeenCalled();
  rerender(<MekaLocalWorkspaceVcs target={target} visible />);
  await screen.findByRole('treeitem', { name: 'vendor/sub · mekaWorkspaceVcs.change.mekaStagedModified' });
  expect(screen.getByText('mekaLocalWorkspaceVcs.p4Coverage.opened-only')).toBeTruthy();
  expect(read).toHaveBeenCalledExactlyOnceWith('local-task', expect.any(String));
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('cancels the exact pending read when leaving the tab', async () => {
  const result = Promise.withResolvers<{ kind: 'unavailable' }>();
  const read = vi.fn(() => result.promise);
  const cancel = vi.fn(async () => undefined);
  vi.stubGlobal('electronAPI', { readMekaLocalWorkspaceVcs: read, cancelMekaLocalWorkspaceVcs: cancel });
  const target = { sessionId: 'local-task', projectId: 'local-project', directory: 'C:/fixture' };
  const view = render(<MekaLocalWorkspaceVcs target={target} visible />);
  await act(async () => undefined);
  const [[, readId]] = read.mock.calls as unknown as string[][];
  view.rerender(<MekaLocalWorkspaceVcs target={target} visible={false} />);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(readId);
  await act(async () => { result.resolve({ kind: 'unavailable' }); });
});
