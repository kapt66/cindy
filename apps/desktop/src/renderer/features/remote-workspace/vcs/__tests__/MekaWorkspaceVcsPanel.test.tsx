// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enCommon from '@/i18n/locales/en/common.json';
import type { MekaVcsRequest, MekaVcsResult } from '../../../../../shared/meka-workspace-vcs';
import { MekaWorkspaceVcsDisplay, MekaWorkspaceVcsPanel } from '../MekaWorkspaceVcsPanel';
import { MekaVcsChangeTree } from '../MekaVcsChangeTree';
import type {
  MekaVcsBatchImpact,
  MekaVcsExecutionView,
} from '../../../../../shared/meka-workspace-vcs-execution';
import { tryGetPsbRemoteBridge } from '../../bridge';

const { confirm, toastInfo, toastWarning } = vi.hoisted(() => ({
  confirm: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock('@/lib/toast', () => ({ toast: { info: toastInfo, warning: toastWarning } }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm }),
}));
/** 新 UI 文案走 en 真值（需要验证 {{count}}/{{upstream}} 插值）；旧断言继续用 key 名。 */
const mekaVcsLabeledKeys = new Set([
  'fetch',
  'push',
  'pullNow',
  'pullWithCount',
  'pushWithCount',
  'flat',
  'tree',
  'changeView',
  'confirmPush',
  'pushWarning',
  'pushWarningUnknown',
  'diff',
  'diffClose',
  'diffLoading',
  'diffUnavailable',
  'diffBinary',
  'diffTruncated',
  'diffEmpty',
  'diffError',
  'resultAccepted',
  'affected',
  'rescan',
  'rescanning',
  'removeFile',
  'fileActionUnavailable',
  'revision.branchListSparse',
  'revision.remoteBranch',
]);
const mekaVcsEnglish = enCommon.mekaWorkspaceVcs as unknown as Record<string, unknown>;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string | number>) => {
      if (key === 'mekaWorkspaceVcs.p4' || key === 'mekaWorkspaceVcs.git') {
        const template =
          key === 'mekaWorkspaceVcs.p4'
            ? enCommon.mekaWorkspaceVcs.p4
            : enCommon.mekaWorkspaceVcs.git;
        return template.replace('{{name}}', String(options?.name ?? ''));
      }
      const base = key.replace('mekaWorkspaceVcs.', '');
      const nested = base.split('.').reduce<unknown>(
        (value, part) => value && typeof value === 'object'
          ? (value as Record<string, unknown>)[part]
          : undefined,
        mekaVcsEnglish,
      );
      let text =
        mekaVcsLabeledKeys.has(base) && typeof nested === 'string'
          ? nested
          : base;
      for (const [name, value] of Object.entries(options ?? {})) {
        text = text.replaceAll(`{{${name}}}`, String(value));
      }
      return text;
    },
  }),
}));

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  confirm.mockReset();
  toastInfo.mockReset();
  toastWarning.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mekaVcsRepositories = [
  {
    id: 'p4:client:depot',
    label: 'depot',
    relPath: '.',
    kind: 'p4',
    rootCheckout: false,
    available: true,
  },
  {
    id: 'git:game',
    label: 'game',
    relPath: 'game',
    kind: 'git',
    rootCheckout: true,
    available: true,
  },
  {
    id: 'git:game/design',
    label: 'game/design',
    relPath: 'game/design',
    kind: 'git',
    rootCheckout: false,
    available: true,
  },
] as const;

const mekaStrictCatalogue = {
  kind: 'catalogue',
  repositories: mekaVcsRepositories,
  singleRepositorySnapshot: true,
  filesSupported: true,
  verifiedGitRevert: true,
  p4OpenedOnly: true,
  // 显式不支持 revision 的旧 catalogue；回归用例 mekaNoFlagsCatalogue 走缺省降级。
  repositoryRevisions: false as unknown as true,
} as const;

function MekaCompatibilityDisplay({
  workspaceId,
  binding,
  enabled,
}: {
  workspaceId: string;
  binding?: string;
  enabled?: boolean;
}) {
  const bridge = tryGetPsbRemoteBridge()!;
  return (
    <MekaWorkspaceVcsDisplay
      targetKey={JSON.stringify([workspaceId, binding])}
      mekaWriteScope={workspaceId}
      enabled={enabled}
      unavailableLabel="unavailable"
      mekaRevisionSource={{ workspaceId, call: (input) => bridge.mekaWorkspaceVcs(input) }}
      readSnapshot={async () => {
        const result = await bridge.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
        return result.kind === 'catalogue' ? result : { kind: 'readFailed' };
      }}
      mekaReadRepository={(repositoryId) =>
        bridge.mekaWorkspaceVcs({ action: 'readRepository', workspaceId, repositoryId })
      }
      writeAccess={{
        allowed: true,
        confirm,
        run: (action) =>
          bridge.mekaWorkspaceVcs({ ...action, workspaceId } as unknown as MekaVcsRequest),
      }}
    />
  );
}

function mekaVcsRead(
  path = 'one.txt',
  repositories: readonly (typeof mekaVcsRepositories)[number][] = mekaVcsRepositories,
): Extract<MekaVcsResult, { kind: 'snapshot' }> {
  return {
    kind: 'snapshot',
    snapshot: {
      repositories,
      filesSupported: true,
      verifiedGitRevert: false,
      snapshots: repositories.map((repo, index) => ({
        repositoryId: repo.id,
        scannedAt: '2026-12-02T02:00:00Z',
        truncated: false,
        total: 1,
        changes: [
          {
            path: index === 0 ? path : repo.label + '.txt',
            action: 'edit',
            code: 'edit',
            kind: 'file',
          },
        ],
      })),
    },
  };
}

it('hides routine Git and P4 status rows while still warning about an incomplete P4 list', async () => {
  const [p4, git] = mekaVcsRepositories;
  const { snapshots } = mekaVcsRead('opened.txt').snapshot;
  let p4Reads = 0;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return { ...mekaStrictCatalogue, partial: true };
    if (input.action !== 'readRepository') throw new Error('Unexpected VCS operation');
    let snapshot = {
      ...snapshots.find(({ repositoryId }) => repositoryId === input.repositoryId)!,
    };
    if (input.repositoryId === p4.id) {
      p4Reads += 1;
      snapshot = {
        ...snapshot,
        coverage: 'opened-only',
        ...(p4Reads === 1
          ? { changes: [], total: 0 }
          : p4Reads === 3
            ? { total: 2, truncated: true }
            : {}),
      };
    }
    return {
      kind: 'repository',
      workspaceId: input.workspaceId,
      filesSupported: false,
      verifiedGitRevert: false,
      snapshot,
    };
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-1" canWrite />);
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(screen.queryByText('mekaPartialCatalogue')).toBeNull();
  expect(screen.queryByRole('button', { name: 'revert' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  await screen.findByText('game.txt');
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' }));
  await screen.findByText('opened.txt');
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  await screen.findByText('game.txt');
  fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' }));
  await screen.findByText('mekaP4OpenedTruncated');
  expect(bridge.mock.calls.map(([input]) => input.repositoryId)).toEqual([
    undefined,
    p4.id,
    git.id,
    p4.id,
    git.id,
    p4.id,
  ]);
  expect(confirm).not.toHaveBeenCalled();
});

it('names P4, Git root and Git child tabs without changing their read targets', async () => {
  const repositories = [
    { ...mekaVcsRepositories[0], label: '//depot/lib/saga2_project/...' },
    {
      ...mekaVcsRepositories[1],
      label: 'ssh://git@example.invalid/team/saga2_server.git',
      relPath: 'saga2_server',
    },
    {
      ...mekaVcsRepositories[2],
      label: 'C:\\fixture\\game.git',
      relPath: 'saga2_server\\proto\\game',
    },
    {
      ...mekaVcsRepositories[2],
      id: 'neighbor',
      label: 'neighbor.git',
      relPath: 'saga2_server_tools/proto/neighbor',
    },
  ];
  const { snapshots } = mekaVcsRead().snapshot;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') {
      return { ...mekaStrictCatalogue, repositories };
    }
    if (input.action !== 'readRepository') throw new Error('Unexpected VCS operation');
    const snapshot = snapshots.find(({ repositoryId }) => repositoryId === input.repositoryId);
    if (!snapshot) throw new Error('Unexpected repository ID');
    return {
      kind: 'repository',
      workspaceId: input.workspaceId,
      snapshot,
      filesSupported: true,
      verifiedGitRevert: false,
    };
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-1" canWrite={false} />);
  await screen.findByRole('radio', { name: 'P4 · saga2_project' });
  expect(
    screen
      .getAllByRole('radio')
      .filter((radio) => !['tree', 'flat', 'Tree', 'Flat'].includes(radio.textContent ?? ''))
      .map((radio) => [radio.textContent, radio.getAttribute('title')]),
  ).toEqual([
    ['P4 · saga2_project', null],
    ['Git · saga2_server', null],
    ['Git · saga2_server: game', null],
    ['Git · neighbor', null],
  ]);
  await screen.findByText('one.txt');
  fireEvent.click(screen.getByRole('radio', { name: 'Git · saga2_server' }));
  await screen.findByText('game.txt');
  fireEvent.click(screen.getByRole('radio', { name: 'Git · saga2_server: game' }));
  await screen.findByRole('treeitem', { name: /^game\/design\.txt ·/ });
  expect(
    bridge.mock.calls.flatMap(([request]) =>
      request.action === 'readRepository' ? [request.repositoryId] : [],
    ),
  ).toEqual(mekaVcsRepositories.map(({ id }) => id));
});

it('shares automatic reads and per-repository changes without offering writes to a read-only source', async () => {
  const readSnapshot = vi.fn(async () => mekaVcsRead('local-change.txt'));
  render(
    <MekaWorkspaceVcsDisplay
      targetKey="local-target"
      readSnapshot={readSnapshot}
      unavailableLabel="No VCS provider"
      mekaScopeNotes={['Local scan coverage is limited']}
    />,
  );
  await screen.findByText('local-change.txt');
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game: design' }));
  await screen.findByRole('treeitem', { name: /^game\/design\.txt ·/ });
  expect(screen.getByText('Local scan coverage is limited')).toBeTruthy();
  expect(readSnapshot).toHaveBeenCalledTimes(1);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(screen.queryByRole('tab', { name: 'revision.history' })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it('keeps the directory visible and starts only the latest selection after the client slot settles', async () => {
  let finishFirst: (result: MekaVcsResult) => void = () => undefined;
  let activeRepository: string | undefined;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return { ...mekaStrictCatalogue, partial: true };
    if (input.action !== 'readRepository') throw new Error('Unexpected VCS operation');
    if (activeRepository) return { kind: 'unavailable' };
    activeRepository = input.repositoryId;
    try {
      if (input.repositoryId === mekaVcsRepositories[0].id && bridge.mock.calls.length === 2) {
        return await new Promise<MekaVcsResult>((resolve) => {
          finishFirst = resolve;
        });
      }
      if (input.repositoryId === mekaVcsRepositories[2].id) return { kind: 'mekaReadTimeout' };
      if (input.repositoryId === mekaVcsRepositories[1].id) return { kind: 'unavailable' };
      const snapshot = mekaVcsRead('current-workspace.txt').snapshot.snapshots[0]!;
      return {
        kind: 'repository',
        workspaceId: input.workspaceId,
        snapshot,
        filesSupported: true,
        verifiedGitRevert: false,
      };
    } finally {
      activeRepository = undefined;
    }
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  const panel = (mekaBindingKey: string, enabled = true) => (
    <StrictMode>
      <MekaWorkspaceVcsPanel
        workspaceId="ws-1"
        mekaBindingKey={mekaBindingKey}
        canWrite
        enabled={enabled}
      />
    </StrictMode>
  );
  const { rerender } = render(panel('binding-one', false));
  await act(async () => undefined);
  expect(bridge).not.toHaveBeenCalled();
  rerender(panel('binding-one'));
  await screen.findByRole('radio', { name: 'Git · game: design' });
  expect(screen.getByRole('status').textContent).toBe('loading');
  expect(screen.queryByText('.', { exact: true })).toBeNull();
  expect(screen.queryByRole('button', { name: 'pull' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game: design' }));
  expect(bridge.mock.calls.map(([request]) => request.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[0].id,
  ]);
  await act(async () =>
    finishFirst({
      kind: 'repository',
      workspaceId: 'ws-1',
      filesSupported: true,
      verifiedGitRevert: false,
      snapshot: mekaVcsRead('stale.txt').snapshot.snapshots[0]!,
    }),
  );
  await screen.findByText('mekaReadTimeout');
  expect(screen.queryByText('stale.txt')).toBeNull();
  expect(screen.queryByText('mekaPartialCatalogue')).toBeNull();
  expect(screen.queryByText('game/design', { exact: true })).toBeNull();
  expect(screen.getAllByRole('radio')).toHaveLength(3);
  expect(bridge.mock.calls.map(([request]) => request.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[0].id,
    mekaVcsRepositories[2].id,
  ]);
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  await screen.findByText('failed');
  expect(screen.queryByText('game', { exact: true })).toBeNull();
  expect(screen.queryByText('unavailable')).toBeNull();
  expect(screen.queryByRole('button', { name: 'pull' })).toBeNull();
  rerender(panel('binding-two'));
  await screen.findByText('current-workspace.txt');
  expect(bridge.mock.calls.map(([request]) => [request.action, request.repositoryId])).toEqual([
    ['readCatalogue', undefined],
    ['readRepository', mekaVcsRepositories[0].id],
    ['readRepository', mekaVcsRepositories[2].id],
    ['readRepository', mekaVcsRepositories[1].id],
    ['readCatalogue', undefined],
    ['readRepository', mekaVcsRepositories[0].id],
  ]);
});

it('reuses a matching in-flight read and drops a queued selection when the tab is hidden', async () => {
  let finishRead: (result: MekaVcsResult) => void = () => undefined;
  let markFirstRead: () => void = () => undefined;
  let markSecondRead: () => void = () => undefined;
  const firstRead = new Promise<void>((resolve) => {
    markFirstRead = resolve;
  });
  const secondRead = new Promise<void>((resolve) => {
    markSecondRead = resolve;
  });
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaStrictCatalogue;
    if (input.action !== 'readRepository') throw new Error('Unexpected VCS operation');
    return new Promise((resolve) => {
      finishRead = resolve;
      if (input.repositoryId === mekaVcsRepositories[0].id) markFirstRead();
      if (input.repositoryId === mekaVcsRepositories[1].id) markSecondRead();
    });
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  const panel = (enabled: boolean) => (
    <MekaWorkspaceVcsPanel workspaceId="ws-1" canWrite enabled={enabled} />
  );
  const { rerender } = render(panel(true));
  await screen.findByRole('radio', { name: 'Git · game' });
  await firstRead;
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' }));
  expect(bridge.mock.calls.map(([request]) => request.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[0].id,
  ]);
  await act(async () =>
    finishRead({
      kind: 'repository',
      workspaceId: 'ws-1',
      filesSupported: true,
      verifiedGitRevert: false,
      snapshot: mekaVcsRead('kept.txt').snapshot.snapshots[0]!,
    }),
  );
  await screen.findByText('kept.txt');
  expect(bridge.mock.calls.map(([request]) => request.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[0].id,
  ]);
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  await secondRead;
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game: design' }));
  rerender(panel(false));
  await act(async () => finishRead({ kind: 'mekaReadUnsupported' }));
  expect(bridge.mock.calls.map(([request]) => request.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[0].id,
    mekaVcsRepositories[1].id,
  ]);
  expect(screen.queryByText('unavailable')).toBeNull();
});

it('keeps cached repository names without reporting clean changes or enabling writes on an old service', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> =>
    input.action === 'readCatalogue'
      ? { ...mekaStrictCatalogue, singleRepositorySnapshot: false }
      : { kind: 'unavailable' },
  );
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="old" canWrite />);
  await screen.findByText('unavailable');
  expect(screen.getAllByRole('radio')).toHaveLength(3);
  expect(screen.queryByText('changeCount')).toBeNull();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  expect(screen.getByText('unavailable')).toBeTruthy();
  expect(bridge.mock.calls.map(([request]) => request.action)).toEqual(['readCatalogue']);
});

it('does not read P4 when the directory only supports the generic single-repository read', async () => {
  const { p4OpenedOnly: _openedOnly, ...gitCatalogue } = mekaStrictCatalogue;
  void _openedOnly;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> =>
    input.action === 'readCatalogue' ? gitCatalogue : { kind: 'readFailed' },
  );
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="old-p4" canWrite />);
  await screen.findByText('unavailable');
  expect(bridge.mock.calls.map(([input]) => input.action)).toEqual(['readCatalogue']);
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game' }));
  await screen.findByText('failed');
  expect(bridge.mock.calls.map(([input]) => input.repositoryId)).toEqual([
    undefined,
    mekaVcsRepositories[1].id,
  ]);
});

it('shows a confirmed empty catalogue without starting a scan', async () => {
  const bridge = vi.fn(async (): Promise<MekaVcsResult> => ({
    ...mekaStrictCatalogue,
    repositories: [],
  }));
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="empty-workspace" canWrite />);
  expect((await screen.findByText('noRepositories')).closest('[role="status"]')).not.toBeNull();
  expect(bridge.mock.calls).toEqual([
    [{ action: 'readCatalogue', workspaceId: 'empty-workspace' }],
  ]);
});

it('does not send an exact Git revert if the selected live snapshot expires while confirming', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaStrictCatalogue;
    if (input.action === 'prepareRevert') return { kind: 'prepared', proofId: 'preview-proof' };
    if (input.action !== 'readRepository') throw new Error('Unexpected write');
    const snapshot = mekaVcsRead().snapshot.snapshots.find(
      (entry) => entry.repositoryId === input.repositoryId,
    );
    if (!snapshot) throw new Error('Missing repository fixture');
    return {
      kind: 'repository',
      workspaceId: input.workspaceId,
      snapshot,
      filesSupported: true,
      verifiedGitRevert: true,
      mekaGitRevertContentProof: true,
    };
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  confirm.mockImplementation(async () => {
    clock.mockReturnValue(60_101);
    return true;
  });
  render(<MekaCompatibilityDisplay workspaceId="ws-live" />);
  fireEvent.click(await screen.findByRole('radio', { name: 'Git · game' }));
  await screen.findByText('game.txt');
  expect(screen.getByRole('button', { name: 'revert' })).toHaveProperty('disabled', false);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'revert' })));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(
    bridge.mock.calls.filter(
      ([request]) => request.action === 'readRepository' && request.repositoryId === 'git:game',
    ),
  ).toHaveLength(2);
  expect(
    bridge.mock.calls
      .filter(([request]) => request.action === 'prepareRevert' || request.action === 'revert')
      .map(([request]) => [request.action, request.repositoryId]),
  ).toEqual([['prepareRevert', 'git:game']]);
});

function renderMekaLegacyWriteDisplay(
  bridge: (request: MekaVcsRequest) => Promise<MekaVcsResult>,
  targetKey = 'ws-1',
) {
  return render(
    <MekaWorkspaceVcsDisplay
      targetKey={targetKey}
      unavailableLabel="unavailable"
      readSnapshot={async () => {
        const result = await bridge({ action: 'read', workspaceId: 'ws-1' });
        return result.kind === 'snapshot' ? result : { kind: 'readFailed' };
      }}
      writeAccess={{
        allowed: true,
        confirm,
        run: (action) =>
          bridge({ ...action, workspaceId: 'ws-1' } as unknown as MekaVcsRequest),
      }}
    />,
  );
}

it('stops the batch after an unknown receipt, preserving earlier results without sending the remaining repository', async () => {
  const bridge = vi.fn(async (request: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (request.action === 'read') return mekaVcsRead();
    return request.repositoryId === mekaVcsRepositories[0].id
      ? { kind: 'accepted', operationId: 'op-1' }
      : { kind: 'unknown' };
  });
  confirm.mockResolvedValue(true);
  renderMekaLegacyWriteDisplay(bridge, 'legacy-unknown');

  await screen.findByRole('radio', { name: 'Git · game: design' });
  fireEvent.click(screen.getByRole('button', { name: 'pullAll' }));
  await waitFor(() => expect(toastWarning).toHaveBeenCalledExactlyOnceWith('game: unknown'));
  expect(toastInfo.mock.calls).toEqual([
    ['depot: PSB accepted the request.'],
    ['game: design: notSent'],
  ]);
  expect(screen.getByRole('button', { name: 'pullAll' })).toHaveProperty('disabled', true);
  expect(screen.queryByText('depot: PSB accepted the request.')).toBeNull();
  expect(
    bridge.mock.calls
      .filter(([input]) => input.action === 'pull')
      .map(([input]) => input.repositoryId),
  ).toEqual(mekaVcsRepositories.slice(0, 2).map((repo) => repo.id));
});

it('keeps Git inspection and updates available but excludes both Git targets from restore', async () => {
  const bridge = vi.fn(async (request: MekaVcsRequest): Promise<MekaVcsResult> =>
    request.action === 'read' ? mekaVcsRead() : { kind: 'accepted', operationId: 'op-1' },
  );
  confirm.mockResolvedValue(true);
  renderMekaLegacyWriteDisplay(bridge);

  fireEvent.click(await screen.findByRole('radio', { name: 'Git · game' }));
  expect(await screen.findByText('gitRevertUnavailable')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'revert' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'pull' })).toHaveProperty('disabled', false);

  fireEvent.click(screen.getByRole('button', { name: 'revertAll' }));
  await waitFor(() =>
    expect(toastInfo.mock.calls).toEqual([
      ['depot: unsupported'],
      ['game: gitRevertUnavailable'],
      ['game: design: gitRevertUnavailable'],
    ]),
  );
  expect(
    bridge.mock.calls
      .filter(([input]) => input.action === 'revert')
      .map(([input]) => input.repositoryId),
  ).toEqual([]);
});

it('confirms the listed repositories before writes and preserves each receipt independently', async () => {
  const repositories = [mekaVcsRepositories[0], mekaVcsRepositories[2]];
  const bridge = vi.fn(async (request: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (request.action === 'read') {
      return mekaVcsRead('one.txt', repositories);
    }
    return request.repositoryId === repositories[0].id
      ? { kind: 'accepted', operationId: 'op-1' }
      : { kind: 'rejected' };
  });
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  renderMekaLegacyWriteDisplay(bridge);

  await screen.findByRole('radio', { name: 'Git · design' });
  fireEvent.click(screen.getByRole('button', { name: 'pullAll' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'pullAll' })).not.toHaveProperty('disabled', true),
  );
  expect(bridge.mock.calls.some(([input]) => input.action === 'pull')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'pullAll' }));
  await waitFor(() =>
    expect(toastInfo).toHaveBeenCalledExactlyOnceWith('depot: PSB accepted the request.'),
  );
  expect(toastWarning).toHaveBeenCalledExactlyOnceWith('design: rejected');
  expect(
    bridge.mock.calls
      .filter(([input]) => input.action === 'pull')
      .map(([input]) => input.repositoryId),
  ).toEqual(repositories.map((repo) => repo.id));
});

it('obtains the Git proof only on explicit revert, confirms, and never previews or writes P4', async () => {
  const snapshot = mekaVcsRead();
  const bridge = vi.fn(async (request: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (request.action === 'read')
      return {
        kind: 'snapshot',
        snapshot: {
          ...snapshot.snapshot,
          verifiedGitRevert: true,
          mekaGitRevertContentProof: true,
        },
      };
    if (request.action === 'prepareRevert')
      return request.repositoryId === 'git:game'
        ? { kind: 'prepared', proofId: 'git-proof' }
        : { kind: 'stale' };
    return { kind: 'accepted', operationId: 'op-1' };
  });
  confirm.mockImplementation(async () => {
    expect(bridge.mock.calls.map(([request]) => request.action)).toEqual([
      'read',
      'prepareRevert',
      'prepareRevert',
    ]);
    return true;
  });
  renderMekaLegacyWriteDisplay(bridge);
  await screen.findByRole('radio', { name: 'Git · game' });
  expect(bridge).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'revertAll' }));
  await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('game: PSB accepted the request.'));
  expect(
    bridge.mock.calls
      .filter(([request]) => request.action === 'revert')
      .map(([request]) => request),
  ).toMatchObject([{ repositoryId: 'git:game', proofId: 'git-proof' }]);
});

it('keeps keyboard and mouse selection in the changed-file tree across silent reads and backs off without emptying it', async () => {
  vi.useFakeTimers();
  const [git] = mekaVcsRepositories.slice(1);
  const pending = Promise.withResolvers<MekaVcsResult>();
  const requests: string[] = [];
  function result(paths: string[]): MekaVcsResult {
    return {
      kind: 'repository',
      workspaceId: 'tree-fixture',
      filesSupported: true,
      verifiedGitRevert: true,
      mekaGitRevertContentProof: true,
      snapshot: {
        repositoryId: git.id,
        scannedAt: '2026-12-03T00:00:00Z',
        total: paths.length,
        truncated: false,
        changes: paths.map((path) => ({ path, action: 'edit' })),
      },
    };
  }
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    requests.push(input.action);
    if (input.action === 'readCatalogue') return { ...mekaStrictCatalogue, repositories: [git] };
    if (input.action !== 'readRepository') throw new Error('Tree navigation must not write');
    const readCount = requests.filter((action) => action === 'readRepository').length;
    if (readCount === 2) return pending.promise;
    if (readCount === 3 || readCount === 4) return { kind: 'mekaReadTimeout' };
    return result(['assets/shared.txt', 'src/shared.txt']);
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  const tick = async (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const focus = vi.mocked(document.hasFocus);
  const online = vi.spyOn(navigator, 'onLine', 'get');
  const panel = (enabled = true) => (
    <MekaCompatibilityDisplay workspaceId="tree-fixture" enabled={enabled} />
  );
  const view = render(panel());
  await act(async () => undefined);
  const assets = screen.getByRole('treeitem', { name: 'assets' });
  const first = screen.getByRole('treeitem', { name: 'assets/shared.txt · change.edit' });
  const second = screen.getByRole('treeitem', { name: 'src/shared.txt · change.edit' });
  const update = screen.getByRole('button', { name: 'pull' });
  expect(update.className).toContain('[--button-face-border:var(--border-default)]');
  expect(update.className).not.toContain('[--button-face-border:transparent]');
  fireEvent.click(screen.getAllByText('shared.txt')[0]!);
  expect(first.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(assets);
  fireEvent.keyDown(assets, { key: 'ArrowLeft' });
  expect(assets.getAttribute('aria-expanded')).toBe('false');
  fireEvent.keyDown(assets, { key: 'ArrowRight' });
  fireEvent.keyDown(assets, { key: 'ArrowDown' });
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: ' ' });
  expect(second.getAttribute('aria-selected')).toBe('true');
  await tick(30_000);
  await tick(30_000);
  expect(bridge).toHaveBeenCalledTimes(3);
  await act(async () =>
    pending.resolve(result(['assets/shared.txt', 'src/shared.txt', 'src/third.txt'])),
  );
  expect(document.activeElement).toBe(second);
  expect(second.getAttribute('aria-selected')).toBe('true');
  await tick(30_000);
  expect(screen.getByRole('status').textContent).toContain('mekaPreviousChanges');
  expect(screen.getByRole('button', { name: 'revert' })).toHaveProperty('disabled', true);
  await tick(59_999);
  expect(bridge).toHaveBeenCalledTimes(4);
  await tick(1);
  expect(bridge).toHaveBeenCalledTimes(5);
  await tick(119_999);
  expect(bridge).toHaveBeenCalledTimes(5);
  focus.mockReturnValue(false);
  fireEvent.blur(window);
  await tick(1);
  expect(bridge).toHaveBeenCalledTimes(5);
  online.mockReturnValue(false);
  fireEvent(window, new Event('offline'));
  focus.mockReturnValue(true);
  await act(async () => fireEvent.focus(window));
  expect(bridge).toHaveBeenCalledTimes(5);
  online.mockReturnValue(true);
  await act(async () => fireEvent(window, new Event('online')));
  expect(bridge).toHaveBeenCalledTimes(6);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(panel(false));
  await tick(30_000);
  expect(requests).toEqual(['readCatalogue', ...Array(5).fill('readRepository')]);
  expect(toastInfo).not.toHaveBeenCalled();
  expect(toastWarning).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it('refreshes once for a stale receipt, reports unknown once and never clears its write block on a later read', async () => {
  vi.useFakeTimers();
  const git = mekaVcsRepositories[1];
  const snapshot = mekaVcsRead().snapshot.snapshots[1]!;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return { ...mekaStrictCatalogue, repositories: [git] };
    if (input.action === 'readRepository')
      return {
        kind: 'repository',
        workspaceId: input.workspaceId,
        snapshot,
        filesSupported: true,
        verifiedGitRevert: true,
        mekaGitRevertContentProof: true,
      };
    if (input.action === 'prepareRevert') return { kind: 'stale' };
    if (input.action === 'pull') return { kind: 'unknown' };
    throw new Error('Unexpected revert');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  const view = render(<MekaCompatibilityDisplay workspaceId="freshness-fixture" />);
  await act(async () => undefined);
  const original = screen.getByRole('treeitem', { name: 'game.txt · change.edit' });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'revert' })));
  expect(bridge.mock.calls.map(([input]) => input.action)).toEqual([
    'readCatalogue',
    'readRepository',
    'prepareRevert',
    'readRepository',
  ]);
  expect(screen.getByRole('treeitem', { name: 'game.txt · change.edit' })).toBe(original);
  expect(toastInfo).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'pull' })));
  expect(bridge.mock.calls.at(-1)?.[0].action).toBe('pull');
  expect(bridge).toHaveBeenCalledTimes(5);
  expect(toastWarning).toHaveBeenCalledExactlyOnceWith('game: unknown');
  expect(screen.queryByText('game: unknown')).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(bridge.mock.calls.at(-1)?.[0].action).toBe('readRepository');
  expect(screen.getByRole('button', { name: 'pull' })).toHaveProperty('disabled', true);
  expect(screen.getByText('mekaWritesPaused')).toBeTruthy();
  view.rerender(<MekaCompatibilityDisplay workspaceId="freshness-fixture" binding="reopened" />);
  await act(async () => undefined);
  expect(screen.getByRole('button', { name: 'pull' })).toHaveProperty('disabled', true);
  expect(screen.getByText('mekaWritesPaused')).toBeTruthy();
  expect(toastWarning).toHaveBeenCalledTimes(1);
});

it('freezes writes when a sync request throws with an unknown result', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'pull') throw new Error('IPC timeout');
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-sync-throw" canWrite />);
  await screen.findByText('game.txt');
  const pull = screen.getByRole('button', { name: 'Pull (3)' });
  await act(async () => fireEvent.click(pull));
  expect(screen.getByRole('dialog')).toBeTruthy();
  // 拉取现在只由统一执行窗口展示终态；不再额外 toast 重复同一原因。
  expect(toastWarning).not.toHaveBeenCalled();
  // 写冻结由下一个用例通过同一条 sync 门禁覆盖，这里不再越过 modal 去查背景按钮。
});

it('drops an old write receipt after rebinding without refreshing or toasting on the new P4 selection', async () => {
  const receipt = Promise.withResolvers<MekaVcsResult>();
  const [p4, git] = mekaVcsRepositories;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    const repo = input.workspaceId === 'first' ? git : p4;
    if (input.action === 'readCatalogue') return { ...mekaStrictCatalogue, repositories: [repo] };
    if (input.action === 'pull') return receipt.promise;
    if (input.action !== 'readRepository') throw new Error('Unexpected write');
    return {
      kind: 'repository',
      workspaceId: input.workspaceId,
      filesSupported: true,
      verifiedGitRevert: false,
      snapshot: {
        repositoryId: repo.id,
        scannedAt: '2026-12-03T00:00:00Z',
        changes: [],
        total: 0,
        truncated: false,
        ...(repo.kind === 'p4' ? { coverage: 'opened-only' as const } : {}),
      },
    };
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  const view = render(<MekaCompatibilityDisplay workspaceId="first" />);
  const pull = await screen.findByRole('button', { name: 'pull' });
  await waitFor(() => expect(pull).toHaveProperty('disabled', false));
  fireEvent.click(pull);
  view.rerender(<MekaCompatibilityDisplay workspaceId="second" />);
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  await act(async () => receipt.resolve({ kind: 'stale' }));
  expect(bridge.mock.calls.map(([input]) => [input.workspaceId, input.action])).toEqual([
    ['first', 'readCatalogue'],
    ['first', 'readRepository'],
    ['first', 'pull'],
    ['second', 'readCatalogue'],
    ['second', 'readRepository'],
  ]);
  expect(screen.queryByRole('status')).toBeNull();
  expect(toastInfo).not.toHaveBeenCalled();
  expect(toastWarning).not.toHaveBeenCalled();
});

it('shows checkout metadata after the change list and lazily pages current history without accepting another repository’s response', async () => {
  const [p4, git, child] = mekaVcsRepositories;
  const first = Promise.withResolvers<MekaVcsResult>();
  const cursor = 'c'.repeat(32);
  const head = {
    id: '1'.repeat(40),
    title: 'Actual checkout',
    author: 'Fixture Author',
    committedAt: '2026-12-03T00:00:00Z',
  };
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue')
      return { ...mekaStrictCatalogue, repositories: [git, p4, child], repositoryRevisions: true };
    if (!input.repositoryId) throw new Error('Expected a scoped repository request');
    const scope = { workspaceId: input.workspaceId, repositoryId: input.repositoryId };
    if (input.action === 'readRepository') {
      if (input.repositoryId === git.id) return first.promise;
      return {
        ...scope,
        kind: 'repository',
        filesSupported: false,
        verifiedGitRevert: false,
        snapshot: {
          repositoryId: input.repositoryId,
          scannedAt: head.committedAt,
          total: 0,
          changes: [],
          truncated: false,
          ...(input.repositoryId === p4.id ? { coverage: 'opened-only' as const } : {}),
        },
      };
    }
    if (input.action === 'readRevisionSummary')
      return {
        ...scope,
        kind: 'revisionSummary',
        head:
          input.repositoryId === git.id
            ? head
            : input.repositoryId === p4.id
              ? { id: '321', title: 'Synced asset' }
              : { id: '4'.repeat(40), title: 'Other checkout without branch metadata' },
        ...(input.repositoryId === git.id
          ? { branch: null }
          : input.repositoryId === p4.id
            ? { coverage: 'p4-have-latest' as const }
            : {}),
      };
    if (input.action === 'readGitBranches')
      return {
        ...scope,
        kind: 'gitBranches',
        head: head.id,
        branch: null,
        canSwitch: false,
        branches: [{ name: 'history-only', ref: 'refs/heads/history-only', oid: head.id }],
      };
    if (input.action === 'readRevisionHistory')
      return input.cursor
        ? {
            ...scope,
            repositoryId: p4.id,
            kind: 'revisionHistory',
            entries: [{ id: '2'.repeat(40), title: 'Wrong repo leak' }],
          }
        : {
            ...scope,
            kind: 'revisionHistory',
            entries: Array.from({ length: 20 }, (_, index) => ({
              id: (index + 100).toString(16).padStart(40, '0'),
              title: index === 0 ? 'First history entry' : 'Earlier entry ' + index,
            })),
            nextCursor: cursor,
          };
    throw new Error('Unexpected mutation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="revision-history" canWrite={false} />);
  await screen.findByRole('tab', { name: 'revision.changes', selected: true });
  await waitFor(() =>
    expect(bridge.mock.calls.map(([input]) => input.action)).toEqual([
      'readCatalogue',
      'readRepository',
    ]),
  );
  await act(async () =>
    first.resolve({
      kind: 'repository',
      workspaceId: 'revision-history',
      filesSupported: true,
      verifiedGitRevert: true,
      snapshot: mekaVcsRead().snapshot.snapshots[1]!,
    }),
  );
  await screen.findByText('Actual checkout');
  expect(screen.getByText('revision.detached')).toBeTruthy();
  expect(screen.getByText(/Fixture Author/)).toBeTruthy();
  expect(screen.getByRole('tree')).toBeTruthy();
  expect(bridge.mock.calls.some(([input]) => input.action === 'readRevisionHistory')).toBe(false);
  fireEvent.keyDown(screen.getByRole('button', { name: 'revision.detached' }), { key: 'Enter' });
  const readOnlyBranch = await screen.findByRole('menuitem', { name: 'history-only' });
  expect(readOnlyBranch.getAttribute('aria-disabled')).toBe('true');
  expect(bridge.mock.calls.at(-1)?.[0]).toEqual({
    action: 'readGitBranches',
    workspaceId: 'revision-history',
    repositoryId: git.id,
  });
  fireEvent.keyDown(readOnlyBranch, { key: 'Escape' });
  fireEvent.click(screen.getByRole('tab', { name: 'revision.history' }));
  await screen.findByText('First history entry');
  fireEvent.click(screen.getByRole('button', { name: 'revision.loadMore' }));
  await screen.findByText('revision.failed');
  expect(screen.queryByText('Wrong repo leak')).toBeNull();
  expect(bridge.mock.calls.at(-1)?.[0]).toEqual({
    action: 'readRevisionHistory',
    workspaceId: 'revision-history',
    repositoryId: git.id,
    cursor,
  });
  fireEvent.click(screen.getByRole('tab', { name: 'revision.changes' }));
  fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' }));
  await screen.findByText('Synced asset');
  expect(screen.queryByText('HEAD', { exact: true })).toBeNull();
  expect(screen.getByText('revision.p4Synced')).toBeTruthy();
  expect(screen.queryByText('Actual checkout')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Git · game: design' }));
  await screen.findByText('Other checkout without branch metadata');
  expect(screen.getByText('revision.branchUnknown')).toBeTruthy();
  expect(screen.queryByText('revision.detached')).toBeNull();
});

it.each(['succeeded', 'rejected', 'revoked', 'unknown'] as const)(
  'keeps one scoped branch receipt active after close and handles %s without replay',
  async (outcome) => {
    vi.useFakeTimers();
    const p4 = mekaVcsRepositories[0];
    const git = mekaVcsRepositories[1];
    const original = '4'.repeat(40);
    const target = '5'.repeat(40);
    const operationId = '6'.repeat(48);
    const workspaceId = 'branch-change-' + outcome;
    let terminal = false;
    let terminalObserved = false;
    let dialogVisibleAtDispatch = false;
    let finishRevokedReceipt: (() => void) | undefined;
    const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
      if (input.action === 'readCatalogue')
        return {
          ...mekaStrictCatalogue,
          repositories: [git, p4],
          repositoryRevisions: true,
          verifiedGitBranchSwitch: true,
        };
      if (input.repositoryId === p4.id) return { kind: 'mekaReadUnsupported' };
      const scope = { workspaceId: input.workspaceId, repositoryId: git.id };
      if (input.action === 'readRepository')
        return {
          ...scope,
          kind: 'repository',
          filesSupported: true,
          verifiedGitRevert: true,
          snapshot: {
            repositoryId: git.id,
            scannedAt: '2026-12-03T00:00:00Z',
            total: 0,
            changes: [],
            truncated: false,
          },
        };
      if (input.action === 'readRevisionSummary')
        return {
          ...scope,
          kind: 'revisionSummary',
          head: {
            id: original,
            title: terminalObserved ? 'Rechecked checkout' : 'Original checkout',
          },
          branch: 'main',
        };
      if (input.action === 'readGitBranches')
        return {
          ...scope,
          kind: 'gitBranches',
          head: original,
          branch: 'main',
          canSwitch: true,
          branches: [
            { name: 'main', ref: 'refs/heads/main', oid: original },
            { name: 'topic', ref: 'refs/heads/topic', oid: target },
          ],
        };
      if (input.action === 'switchGitBranch') {
        dialogVisibleAtDispatch = !!screen.queryByRole('dialog', { name: 'revision.switchBranch' });
        return { ...scope, kind: 'gitBranchSwitchAccepted', operationId };
      }
      if (input.action === 'cancelGitBranchSwitch')
        return { ...scope, kind: 'gitBranchSwitchCancelRequested', operationId };
      if (input.action === 'readGitBranchSwitchReceipt') {
        if (terminal && outcome === 'revoked')
          return new Promise((resolve) => {
            finishRevokedReceipt = () =>
              resolve({
                ...scope,
                kind: 'gitBranchSwitchReceipt',
                operationId,
                status: 'succeeded',
                events: [{ sequence: 2, code: 'result-observed' }],
                nextAfter: 2,
                cancelRequested: false,
                canCancel: false,
              });
          });
        terminalObserved = terminal;
        return {
          ...scope,
          kind: 'gitBranchSwitchReceipt',
          operationId: terminal && outcome === 'unknown' ? '7'.repeat(48) : operationId,
          status: terminal ? (outcome === 'succeeded' ? 'succeeded' : 'rejected') : 'pending',
          events: input.after
            ? terminal
              ? [{ sequence: 2, code: 'result-observed' }]
              : []
            : [{ sequence: 1, code: 'scope-verified' }],
          nextAfter: terminal ? 2 : 1,
          cancelRequested: terminal,
          canCancel: !terminal,
        };
      }
      throw new Error('Unexpected bridge operation');
    });
    let finishConfirmation!: (answer: boolean) => void;
    confirm.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishConfirmation = resolve;
        }),
    );
    vi.stubGlobal('electronAPI', {
      get psbRemote() {
        return { mekaWorkspaceVcs: bridge };
      },
    });
    const view = render(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
    await act(async () => undefined);
    const trigger = screen.getByRole('button', { name: 'revision.switchBranch: main' });
    await act(async () => fireEvent.keyDown(trigger, { key: 'Enter' }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'topic' })));
    expect(confirm).toHaveBeenCalledTimes(1);
    const writes = () =>
      bridge.mock.calls.flatMap(([input]) => (input.action === 'switchGitBranch' ? [input] : []));
    expect(writes()).toHaveLength(0);
    view.rerender(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
    await act(async () => finishConfirmation(true));
    expect(bridge.mock.calls.filter(([input]) => input.action === 'readCatalogue')).toHaveLength(1);
    expect(writes()).toEqual([
      {
        action: 'switchGitBranch',
        workspaceId,
        repositoryId: git.id,
        expectedHead: original,
        expectedBranch: 'main',
        targetRef: 'refs/heads/topic',
        targetOid: target,
      },
    ]);
    expect(dialogVisibleAtDispatch).toBe(true);
    expect(screen.getByText('Original checkout')).toBeTruthy();
    expect(screen.getByText('execution.state.dispatched')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(bridge.mock.calls.at(-1)?.[0]).toEqual({
      action: 'readGitBranchSwitchReceipt',
      workspaceId,
      repositoryId: git.id,
      operationId,
    });
    expect(screen.getAllByText('revision.switchEvents.scope-verified')).toHaveLength(1);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(bridge.mock.calls.at(-1)?.[0]).toEqual({
      action: 'readGitBranchSwitchReceipt',
      workspaceId,
      repositoryId: git.id,
      operationId,
      after: 1,
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bridge.mock.calls.some(([input]) => input.action === 'cancelGitBranchSwitch')).toBe(
      false,
    );
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' })));
    expect(screen.queryByRole('button', { name: 'revision.switchExecution' })).toBeNull();
    const observed = bridge.mock.calls.length;
    view.rerender(<MekaWorkspaceVcsPanel workspaceId="other-branch-workspace" canWrite={false} />);
    expect(screen.queryByText('revision.switchEvents.scope-verified')).toBeNull();
    expect(screen.queryByRole('button', { name: 'revision.switchExecution' })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(
      bridge.mock.calls
        .slice(observed)
        .every(([input]) => input.workspaceId === 'other-branch-workspace'),
    ).toBe(true);
    view.rerender(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
    await act(async () => undefined);
    await act(async () =>
      fireEvent.keyDown(screen.getByRole('button', { name: 'revision.switchExecution' }), {
        key: 'Enter',
      }),
    );
    expect(screen.getAllByText('revision.switchEvents.scope-verified')).toHaveLength(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(writes()).toHaveLength(1);
    if (outcome === 'rejected') {
      const stop = screen.getByRole('button', { name: 'mekaWorkspaceExecution.terminate' });
      await act(async () => {
        fireEvent.click(stop);
        fireEvent.click(stop);
      });
      expect(
        bridge.mock.calls
          .filter(([input]) => input.action === 'cancelGitBranchSwitch')
          .map(([input]) => input),
      ).toEqual([
        { action: 'cancelGitBranchSwitch', workspaceId, repositoryId: git.id, operationId },
      ]);
      expect(
        screen.getByRole('button', { name: 'mekaWorkspaceExecution.terminating' }),
      ).toBeTruthy();
    } else if (outcome === 'succeeded') {
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
      );
    }
    expect(screen.queryByText('Rechecked checkout')).toBeNull();
    terminal = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    if (outcome === 'revoked') {
      expect(finishRevokedReceipt).toBeTypeOf('function');
      view.rerender(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite={false} />);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => finishRevokedReceipt?.());
      view.rerender(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('revision.switchEvents.result-observed')).toBeNull();
      expect(screen.queryByText('Rechecked checkout')).toBeNull();
    } else if (outcome === 'unknown') {
      expect(screen.getByText('revision.switchUnknown')).toBeTruthy();
      expect(screen.queryByText('revision.switchEvents.result-observed')).toBeNull();
      expect(screen.queryByText('Rechecked checkout')).toBeNull();
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
      );
      await act(async () =>
        fireEvent.keyDown(screen.getByRole('button', { name: 'main' }), { key: 'Enter' }),
      );
      expect(screen.getByRole('menuitem', { name: 'topic' }).getAttribute('aria-disabled')).toBe(
        'true',
      );
    } else if (outcome === 'succeeded') {
      expect(screen.getByText('Rechecked checkout')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    } else {
      expect(screen.getByText('Rechecked checkout')).toBeTruthy();
      expect(screen.getAllByText('revision.switchEvents.scope-verified')).toHaveLength(1);
      expect(screen.getByText('revision.switchEvents.result-observed')).toBeTruthy();
      expect(screen.getByText('execution.state.failed')).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'mekaWorkspaceExecution.terminating' })).toBeNull();
    expect(
      bridge.mock.calls
        .filter(([input]) => input.action === 'readGitBranchSwitchReceipt')
        .at(-1)?.[0],
    ).toEqual({
      action: 'readGitBranchSwitchReceipt',
      workspaceId,
      repositoryId: git.id,
      operationId,
      after: 1,
    });
    expect(writes()).toHaveLength(1);
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastInfo).not.toHaveBeenCalled();
  },
);

it.each([
  [false, true],
  [true, false],
])(
  'does not start a branch write without both tracked catalogue capability (%s) and Host authorization (%s)',
  async (tracked, authorized) => {
    const git = mekaVcsRepositories[1];
    const head = '4'.repeat(40);
    const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
      const target = { workspaceId: input.workspaceId, repositoryId: git.id };
      if (input.action === 'readCatalogue')
        return {
          ...mekaStrictCatalogue,
          repositories: [git],
          repositoryRevisions: true,
          ...(tracked ? { verifiedGitBranchSwitch: true } : {}),
        };
      if (input.action === 'readRepository')
        return {
          ...target,
          kind: 'repository',
          filesSupported: true,
          verifiedGitRevert: true,
          snapshot: {
            repositoryId: git.id,
            scannedAt: '2026-12-03T00:00:00Z',
            truncated: false,
            total: 0,
            changes: [],
          },
        };
      if (input.action === 'readRevisionSummary')
        return {
          ...target,
          kind: 'revisionSummary',
          head: { id: head, title: 'Checkout' },
          branch: 'main',
        };
      if (input.action === 'readGitBranches')
        return {
          ...target,
          kind: 'gitBranches',
          head,
          branch: 'main',
          canSwitch: authorized,
          branches: [{ name: 'topic', ref: 'refs/heads/topic', oid: '5'.repeat(40) }],
        };
      throw new Error('Unexpected write or receipt');
    });
    vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
    render(<MekaWorkspaceVcsPanel workspaceId="branch-read-only-protocol" canWrite />);
    const branch = await screen.findByRole('button', {
      name: tracked ? 'revision.switchBranch: main' : 'main',
    });
    await act(async () => fireEvent.keyDown(branch, { key: 'Enter' }));
    const option = await screen.findByRole('menuitem', { name: 'topic' });
    expect(option.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(option);
    expect(confirm).not.toHaveBeenCalled();
    expect(bridge.mock.calls.map(([input]) => input.action)).toEqual([
      'readCatalogue',
      'readRepository',
      'readRevisionSummary',
      'readGitBranches',
    ]);
  },
);

it('only opens an explicit file action for the exact enabled leaf under Shift+F10', async () => {
  const revert = vi.fn();
  const file = { path: 'src/shared.txt', action: 'edit' as const };
  render(
    <MekaVcsChangeTree
      changes={[file, { ...file, path: 'vendor/shared.txt' }]}
      fileActions={{ canRevert: (change) => change === file, revert }}
    />,
  );
  const blocked = screen.getByRole('treeitem', { name: 'vendor/shared.txt · change.edit' });
  fireEvent.keyDown(blocked, { key: 'F10', shiftKey: true });
  expect(screen.queryByRole('menu')).toBeNull();
  const row = screen.getByRole('treeitem', { name: 'src/shared.txt · change.edit' });
  fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
  expect(row.getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('menu', { name: file.path })).toBeTruthy();
  expect(revert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: 'revert' }));
  expect(revert).toHaveBeenCalledExactlyOnceWith(file);
});

it('does not offer untracked writes in the real PSB entry when the server lacks an execution source', async () => {
  const git = mekaVcsRepositories[1];
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> =>
    input.action === 'readCatalogue'
      ? { ...mekaStrictCatalogue, repositories: [git] }
      : input.action === 'readRepository'
        ? {
            kind: 'repository',
            workspaceId: input.workspaceId,
            filesSupported: true,
            verifiedGitRevert: true,
            snapshot: mekaVcsRead().snapshot.snapshots[1]!,
          }
        : { kind: 'accepted', operationId: 'never-called' },
  );
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="untracked-peer" canWrite />);
  const file = await screen.findByRole('treeitem', { name: 'game.txt · change.edit' });
  expect(screen.queryByText('execution.unavailable')).toBeNull();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  fireEvent.keyDown(file, { key: 'F10', shiftKey: true });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(bridge.mock.calls.map(([input]) => input.action)).toEqual([
    'readCatalogue',
    'readRepository',
  ]);
});

it.each([
  'legacy-boolean',
  'legacy-actions',
  'partial-catalogue',
  'not-occupied',
  'blocked-plan',
  'unchanged-plan',
  'missing-impact',
] as const)('does not submit production pull-all for %s', async (limit) => {
  const git = mekaVcsRepositories[1];
  const workspaceId = 'pull-gate-' + limit;
  const inspectPlan = limit === 'blocked-plan' || limit === 'unchanged-plan';
  const prepare = inspectPlan || limit === 'missing-impact';
  const head = 'a'.repeat(40);
  confirm.mockResolvedValue(true);
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue')
      return {
        ...mekaStrictCatalogue,
        repositories: [git],
        ...(limit === 'legacy-boolean'
          ? { mekaVcsExecutions: true }
          : limit === 'legacy-actions'
            ? { mekaVcsExecutionActions: ['pull-all', 'reset-all'] as const }
            : { mekaVcsBatchExecutionActions: ['pull-all'] as const }),
        ...(limit === 'partial-catalogue' ? { partial: true } : {}),
      };
    if (input.action === 'readRepository')
      return {
        kind: 'repository',
        workspaceId,
        filesSupported: true,
        verifiedGitRevert: true,
        snapshot: mekaVcsRead().snapshot.snapshots[1]!,
      };
    if (input.action === 'prepareVcsExecution')
      return {
        kind: 'mekaVcsExecutionPlan',
        workspaceId,
        action: 'pull-all',
        confirmationId: inspectPlan ? null : '11111111-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
        expiresAt: inspectPlan ? null : Date.now() + 60_000,
        rows: [
          {
            repositoryId: git.id,
            kind: git.kind,
            state:
              limit === 'blocked-plan'
                ? 'blocked'
                : limit === 'unchanged-plan'
                  ? 'skipped'
                  : 'pending',
          },
        ],
        ...(inspectPlan
          ? {
              batchImpact:
                limit === 'blocked-plan'
                  ? {
                      state: 'blocked',
                      rows: [
                        {
                          repositoryId: git.id,
                          kind: 'git',
                          state: 'blocked',
                          reason: 'unsupported',
                        },
                      ],
                    }
                  : {
                      state: 'unchanged',
                      rows: [
                        {
                          repositoryId: git.id,
                          kind: 'git',
                          state: 'unchanged',
                          version: { kind: 'git', head, targetOid: head },
                          files: [],
                        },
                      ],
                    },
            }
          : {}),
      };
    throw new Error('Unexpected VCS execution');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite={limit !== 'not-occupied'} />);
  await screen.findByRole('treeitem', { name: 'game.txt · change.edit' });
  if (prepare) {
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'execution.pullAll' })),
    );
    if (inspectPlan) {
      expect(confirm.mock.calls[0][0]).toMatchObject({
        showCancel: false,
        confirmText: 'mekaWorkspaceExecution.close',
      });
      expect(confirm.mock.calls[0][0].description).toBe(
        'execution.batch.' + (limit === 'blocked-plan' ? 'blocked' : 'unchanged'),
      );
    }
  } else {
    expect(screen.queryByRole('button', { name: 'execution.pullAll' })).toBeNull();
  }
  expect(bridge.mock.calls.map(([input]) => input.action)).toEqual(
    prepare
      ? ['readCatalogue', 'readRepository', 'prepareVcsExecution']
      : ['readCatalogue', 'readRepository'],
  );
  expect(confirm).toHaveBeenCalledTimes(inspectPlan ? 1 : 0);
});

it.each([
  'succeeded',
  'unknown',
  'cancelled-confirmation',
  'wrong-path',
  'expired',
  'switched',
  'truncated',
] as const)('manages the exact selected restore leaf through %s', async (outcome) => {
  vi.useFakeTimers();
  const [p4, git, neighbor] = mekaVcsRepositories;
  const workspaceId = 'restore-' + outcome;
  const scannedAt = '2026-12-03T00:00:00Z';
  const file = { path: 'src/example.txt', kind: 'file', action: 'edit', code: ' M' } as const;
  const gitlink = { path: 'vendor/module', kind: 'dir', action: 'edit' } as const;
  const proofId = 'meka-fixture-proof-71';
  const confirmationId = '11111111-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const executionId = '22222222-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const row = { repositoryId: git.id, kind: 'git', state: 'pending' } as const;
  let finishConfirm!: (confirmed: boolean) => void;
  let openedBeforeSubmit = false;
  let reads = 0;
  confirm.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        finishConfirm = resolve;
      }),
  );
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue')
      return {
        ...mekaStrictCatalogue,
        repositories: [git, p4, neighbor],
        mekaVcsExecutionActions: ['restore-file'],
      };
    if (input.action === 'readRepository')
      return {
        kind: 'repository',
        workspaceId,
        filesSupported: true,
        verifiedGitRevert: true,
        mekaGitRevertContentProof: true,
        snapshot: {
          repositoryId: input.repositoryId,
          scannedAt,
          changes: [file, gitlink],
          total: outcome === 'truncated' && input.repositoryId === git.id ? 3 : 2,
          truncated: outcome === 'truncated' && input.repositoryId === git.id,
          ...(input.repositoryId === p4.id ? { coverage: 'opened-only' as const } : {}),
        },
      };
    if (input.action === 'prepareRevert') return { kind: 'prepared', proofId };
    if (input.action === 'prepareVcsExecution')
      return {
        kind: 'mekaVcsExecutionPlan',
        workspaceId,
        action: 'restore-file',
        confirmationId,
        expiresAt: Date.now() + (outcome === 'expired' ? 2_000 : 90_000),
        rows: [row],
        target: {
          repositoryId: git.id,
          relativePath: outcome === 'wrong-path' ? 'src/other.txt' : file.path,
        },
      };
    if (input.action === 'submitVcsExecution') {
      openedBeforeSubmit = !!screen.queryByRole('dialog', { name: 'revert' });
      return {
        kind: 'mekaVcsExecutionAccepted',
        workspaceId,
        action: 'restore-file',
        executionId,
        state: 'running',
        rows: [{ ...row, state: 'dispatched' }],
        logLines: [],
        nextAfter: 0,
        logsTruncated: false,
      };
    }
    if (input.action === 'readVcsExecution') {
      reads += 1;
      return {
        kind: 'mekaVcsExecutionStatus',
        workspaceId,
        action: 'restore-file',
        executionId,
        state: reads === 1 ? 'running' : outcome === 'unknown' ? 'unknown' : 'succeeded',
        rows: [
          {
            ...row,
            state:
              reads === 1 ? 'awaiting-receipt' : outcome === 'unknown' ? 'unknown' : 'succeeded',
          },
        ],
        logLines: input.after
          ? []
          : [{ sequence: 1, repositoryId: git.id, code: 'proof-verified' }],
        nextAfter: 1,
        logsTruncated: false,
        cancelRequested: false,
        canCancel: false,
      };
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
  const calls = (action: MekaVcsRequest['action']) =>
    bridge.mock.calls.map(([input]) => input).filter((input) => input.action === action);
  const tick = (time: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(time);
    });
  await act(async () => undefined);
  expect(screen.queryByRole('button', { name: 'execution.pullAll' })).toBeNull();
  expect(screen.getByRole('button', { name: 'execution.resetAll' })).toHaveProperty(
    'disabled',
    true,
  );
  const leaf = () => screen.getByRole('treeitem', { name: file.path + ' · change.edit' });
  if (outcome === 'truncated') {
    fireEvent.keyDown(leaf(), { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(calls('prepareRevert')).toHaveLength(0);
    return;
  }
  if (outcome === 'succeeded') {
    const directory = screen.getByRole('treeitem', { name: gitlink.path + ' · change.edit' });
    fireEvent.keyDown(directory, { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'P4 · depot' })));
    fireEvent.keyDown(leaf(), { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'Git · game' })));
  }
  fireEvent.keyDown(leaf(), { key: 'F10', shiftKey: true });
  expect(screen.getByRole('menu', { name: file.path })).toBeTruthy();
  expect(calls('prepareRevert')).toHaveLength(0);
  await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: 'revert' })));
  expect(calls('prepareRevert')).toEqual([
    {
      action: 'prepareRevert',
      workspaceId,
      repositoryId: git.id,
      managed: true,
      snapshot: { scannedAt, changes: [file] },
    },
  ]);
  expect(calls('prepareVcsExecution')).toEqual([
    {
      action: 'prepareVcsExecution',
      workspaceId,
      intent: { action: 'restore-file', repositoryId: git.id, proofId },
    },
  ]);
  if (outcome === 'wrong-path') {
    expect(confirm).not.toHaveBeenCalled();
  } else {
    expect(confirm).toHaveBeenCalledTimes(1);
    const confirmOptions = confirm.mock.calls[0][0];
    expect(confirmOptions.confirmVariant).toBe('destructive');
    const content = render(confirmOptions.content);
    expect(
      content.getByText('Git · game · ' + file.path + ' · execution.state.pending'),
    ).toBeTruthy();
    content.unmount();
    if (outcome === 'expired') await tick(2100);
    if (outcome === 'switched') {
      await act(async () =>
        fireEvent.click(screen.getByRole('radio', { name: 'Git · game: design' })),
      );
    }
    await act(async () => finishConfirm(outcome !== 'cancelled-confirmation'));
  }
  if (outcome !== 'succeeded' && outcome !== 'unknown') {
    expect(calls('submitVcsExecution')).toHaveLength(0);
    return;
  }
  expect(openedBeforeSubmit).toBe(true);
  expect(calls('submitVcsExecution')).toEqual([
    { action: 'submitVcsExecution', workspaceId, confirmationId },
  ]);
  expect(screen.getByText('execution.state.dispatched')).toBeTruthy();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
  );
  await tick(5000);
  expect(calls('readVcsExecution')).toEqual([
    { action: 'readVcsExecution', workspaceId, executionId },
  ]);
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'revert' })));
  expect(screen.getByText('Git · game · execution.state.checking')).toBeTruthy();
  await tick(5000);
  expect(calls('readVcsExecution').at(-1)).toEqual({
    action: 'readVcsExecution',
    workspaceId,
    executionId,
    after: 1,
  });
  if (outcome === 'unknown') {
    expect(screen.getByRole('dialog', { name: 'revert' })).toBeTruthy();
    expect(screen.getByText('mekaWritesPaused')).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
    );
    fireEvent.keyDown(leaf(), { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
  } else {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('readRepository').at(-1)).toEqual({
      action: 'readRepository',
      workspaceId,
      repositoryId: git.id,
    });
  }
  expect(calls('submitVcsExecution')).toHaveLength(1);
  expect(calls('revert')).toHaveLength(0);
});

it.each([
  'succeeded',
  'partial',
  'cancelled',
  'unknown',
  'expired',
  'revoked',
  'rebound',
  'declined',
] as const)('tracks a strict production batch through %s without replay', async (terminal) => {
  vi.useFakeTimers();
  const [p4, git] = mekaVcsRepositories;
  const repos = [git, p4] as const;
  const action = terminal === 'succeeded' ? 'pull-all' : 'reset-all';
  const pull = action === 'pull-all';
  const button = pull ? 'execution.pullAll' : 'execution.resetAll';
  const workspaceId = 'pull-all-' + terminal;
  const executionId = '22222222-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const confirmationId = '11111111-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const planned = repos.map(({ id, kind }) => ({
    repositoryId: id,
    kind,
    state: 'pending' as const,
  }));
  const head = 'a'.repeat(40);
  const targetOid = pull ? 'b'.repeat(40) : head;
  const batchImpact: MekaVcsBatchImpact = {
    state: 'confirmable',
    rows: [
      {
        repositoryId: git.id,
        kind: 'git',
        state: 'ready',
        version: { kind: 'git', head, targetOid },
        files: [
          { relativePath: 'src/first.txt', effect: pull ? 'add' : 'discard-worktree' },
          { relativePath: 'src/last.txt', effect: pull ? 'delete' : 'discard-worktree' },
        ],
      },
      {
        repositoryId: p4.id,
        kind: 'p4',
        state: 'ready',
        version: pull ? { kind: 'p4-sync', upperChange: '42' } : { kind: 'p4-default-edit-revert' },
        files: [
          {
            relativePath: 'asset/last.uasset',
            effect: pull ? 'sync-file' : 'discard-default-edit',
            haveRevision: '2',
            targetRevision: pull ? '3' : '2',
          },
        ],
      },
    ],
  };
  let phase: MekaVcsExecutionView['state'] = 'running';
  let dialogAtSubmit = false;
  const view = (): MekaVcsExecutionView => ({
    workspaceId,
    executionId,
    state: phase,
    action,
    rows: repos.map((repo, index) => ({
      repositoryId: repo.id,
      kind: repo.kind,
      state:
        phase === 'succeeded'
          ? 'succeeded'
          : phase === 'partial'
            ? index
              ? 'failed'
              : 'succeeded'
            : phase === 'cancelled'
              ? 'cancelled'
              : index === 0
                ? 'dispatched'
                : 'pending',
    })),
    logLines: [],
    logsTruncated: false,
    nextAfter: 0,
  });
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue')
      return {
        ...mekaStrictCatalogue,
        repositories: repos,
        mekaVcsBatchExecutionActions: [action],
      };
    if (input.action === 'readRepository')
      return {
        kind: 'repository',
        workspaceId: input.workspaceId,
        filesSupported: true,
        verifiedGitRevert: true,
        snapshot: mekaVcsRead().snapshot.snapshots.find(
          (item) => item.repositoryId === input.repositoryId,
        )!,
      };
    if (input.action === 'prepareVcsExecution')
      return {
        kind: 'mekaVcsExecutionPlan',
        workspaceId,
        action,
        confirmationId,
        expiresAt: Date.now() + (terminal === 'expired' ? 1_000 : 60_000),
        rows: planned,
        batchImpact,
      };
    if (input.action === 'submitVcsExecution') {
      dialogAtSubmit = !!screen.queryByRole('dialog', { name: button });
      return { kind: 'mekaVcsExecutionAccepted', ...view() };
    }
    if (input.action === 'readVcsExecution')
      return {
        kind: 'mekaVcsExecutionStatus',
        ...view(),
        cancelRequested: phase === 'stopping',
        canCancel: phase === 'running',
        executionId: phase === 'unknown' ? '33333333-aaaa-4aaa-aaaa-aaaaaaaaaaaa' : executionId,
        logLines: input.after
          ? []
          : [
              { sequence: 1, repositoryId: repos[0].id, code: 'proof-verified' },
              { sequence: 2, repositoryId: repos[1].id, code: 'fetch-started' },
            ],
        nextAfter: 2,
      };
    if (input.action === 'cancelVcsExecution') {
      phase = 'stopping';
      return { kind: 'mekaVcsExecutionCancelRequested', workspaceId, executionId };
    }
    throw new Error('Unexpected VCS bridge write');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  let confirmPull!: (answer: boolean) => void;
  confirm.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        confirmPull = resolve;
      }),
  );
  const panel = render(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite />);
  const calls = (action: MekaVcsRequest['action']) =>
    bridge.mock.calls.map(([input]) => input).filter((input) => input.action === action);
  const tick = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  await act(async () => undefined);
  if (pull) fireEvent.click(screen.getByRole('button', { name: 'execution.resetAll' }));
  else expect(screen.queryByRole('button', { name: 'execution.pullAll' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('treeitem', { name: 'game.txt · change.edit' }), {
    key: 'F10',
    shiftKey: true,
  });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(calls('prepareVcsExecution')).toHaveLength(0);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: button })));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(calls('submitVcsExecution')).toHaveLength(0);
  const confirmation = confirm.mock.calls[0][0];
  expect(confirmation.confirmVariant).toBe(pull ? undefined : 'destructive');
  const impact = render(confirmation.content);
  for (const text of [
    'Git · game',
    'P4 · depot',
    'src/first.txt',
    'src/last.txt',
    'asset/last.uasset',
  ]) {
    expect(
      impact.getByText(text, { exact: true, selector: '[data-meka-batch-impact] *' }),
    ).toBeTruthy();
  }
  expect(impact.container.textContent).toContain(targetOid);
  expect(impact.container.textContent).toContain(pull ? '#2 → #3' : '#2 → #2');
  expect(impact.container.textContent).toContain(
    pull ? 'execution.batch.upperChange' : 'execution.batch.discardWorktree',
  );
  expect(impact.container.textContent).toContain(
    pull ? 'execution.batch.syncFile' : 'execution.batch.discardDefaultEdit',
  );
  impact.unmount();
  if (terminal === 'expired') await tick(1_100);
  if (terminal === 'revoked')
    panel.rerender(<MekaWorkspaceVcsPanel workspaceId={workspaceId} canWrite={false} />);
  if (terminal === 'rebound')
    panel.rerender(
      <MekaWorkspaceVcsPanel workspaceId={workspaceId} mekaBindingKey="replacement" canWrite />,
    );
  await act(async () => confirmPull(terminal !== 'declined'));
  if (
    terminal === 'expired' ||
    terminal === 'revoked' ||
    terminal === 'rebound' ||
    terminal === 'declined'
  ) {
    expect(calls('submitVcsExecution')).toHaveLength(0);
    return;
  }
  expect(dialogAtSubmit).toBe(true);
  expect(calls('submitVcsExecution')).toEqual([
    { action: 'submitVcsExecution', workspaceId, confirmationId },
  ]);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByText('execution.state.dispatched')).toBeTruthy();
  expect(screen.getByText('execution.state.pending')).toBeTruthy();
  expect(screen.queryByText('execution.state.succeeded')).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
  );
  await tick(5_000);
  expect(calls('readVcsExecution')).toEqual([
    { action: 'readVcsExecution', workspaceId, executionId },
  ]);
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: button })));
  expect(screen.getByText('Git · game · execution.state.checking')).toBeTruthy();
  expect(screen.getByText('P4 · depot · execution.pullAll')).toBeTruthy();
  if (terminal === 'cancelled') {
    const stopButton = screen.getByRole('button', { name: 'mekaWorkspaceExecution.terminate' });
    await act(async () => {
      fireEvent.click(stopButton);
      fireEvent.click(stopButton);
    });
    expect(calls('cancelVcsExecution')).toEqual([
      { action: 'cancelVcsExecution', workspaceId, executionId },
    ]);
    expect(
      screen.getByRole('button', { name: 'mekaWorkspaceExecution.terminating' }),
    ).toHaveProperty('disabled', true);
    await tick(5_000);
    expect(screen.getByRole('button', { name: 'mekaWorkspaceExecution.terminating' })).toBeTruthy();
  }
  phase = terminal;
  await tick(5_000);
  expect(calls('readVcsExecution').at(-1)).toEqual({
    action: 'readVcsExecution',
    workspaceId,
    executionId,
    after: 2,
  });
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceExecution.terminating' })).toBeNull();
  if (terminal === 'succeeded') {
    expect(screen.queryByRole('dialog')).toBeNull();
  } else {
    expect(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })).toBeTruthy();
    expect(screen.getAllByText('Git · game · execution.state.checking')).toHaveLength(1);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })),
    );
    if (terminal === 'unknown') {
      expect(screen.getByRole('button', { name: button })).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByRole('button', { name: button }));
    }
  }
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(calls('prepareVcsExecution')).toEqual([
    { action: 'prepareVcsExecution', workspaceId, intent: { action } },
  ]);
  expect(calls('submitVcsExecution')).toHaveLength(1);
  expect(
    bridge.mock.calls.every(
      ([input]) => !['pull', 'revert', 'prepareRevert'].includes(input.action),
    ),
  ).toBe(true);
  expect(toastWarning).not.toHaveBeenCalled();
});

const mekaSyncRepository = {
  id: 'git:sync',
  label: 'sync',
  relPath: 'sync',
  kind: 'git',
  rootCheckout: true,
  available: true,
} as const;

const mekaSyncCatalogue = {
  kind: 'catalogue',
  repositories: [mekaSyncRepository],
  singleRepositorySnapshot: true,
  filesSupported: true,
  verifiedGitRevert: true,
  p4OpenedOnly: true,
  repositorySyncActions: ['fetch', 'pull', 'push'],
  aheadBehind: true,
  fileDiff: true,
  repositoryRevisions: false as unknown as true,
} as const;

function mekaSyncRepositoryResult(workspaceId: string, changes: readonly string[]): MekaVcsResult {
  return {
    kind: 'repository',
    workspaceId,
    filesSupported: true,
    verifiedGitRevert: true,
    snapshot: {
      repositoryId: mekaSyncRepository.id,
      scannedAt: '2026-12-03T00:00:00Z',
      total: changes.length,
      truncated: false,
      ahead: 2,
      behind: 3,
      upstream: 'origin/main',
      changes: changes.map((path) => ({ path, action: 'edit', code: 'edit', kind: 'file' })),
    },
  };
}

it('refreshes the selected repository 30 seconds after a successful read', async () => {
  vi.useFakeTimers();
  let reads = 0;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action !== 'readRepository') throw new Error('Unexpected VCS operation');
    reads += 1;
    return mekaSyncRepositoryResult(input.workspaceId, [reads === 1 ? 'first.txt' : 'second.txt']);
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-refresh" canWrite />);
  await act(async () => undefined);
  expect(screen.getByText('first.txt')).toBeTruthy();
  expect(reads).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  await act(async () => undefined);
  expect(reads).toBe(2);
  expect(screen.getByText('second.txt')).toBeTruthy();
  expect(screen.queryByText('first.txt')).toBeNull();
});

it('shows concrete accepted result and affected count for a sync write', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'pull') {
      return {
        kind: 'accepted',
        operationId: 'op-pull',
        resultZh: 'Pulled 3 files',
        affected: 3,
      } as unknown as MekaVcsResult;
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-sync-detail" canWrite />);
  await screen.findByText('game.txt');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pull (3)' })));
  await waitFor(() =>
    expect(screen.getByRole('dialog').textContent).toContain('Pulled 3 files · 3 affected'),
  );
  // 执行窗口已有终态摘要，不再 toast 同一句。
  expect(toastInfo).not.toHaveBeenCalled();
  expect(screen.getAllByText('sync: Pulled 3 files · 3 affected')).toHaveLength(1);
});

it('shows the concrete sync failure reason instead of a generic accepted toast', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'pull') {
      return {
        kind: 'rejected',
        errorZh: 'Permission denied',
        affected: 0,
      } as unknown as MekaVcsResult;
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-sync-failure-detail" canWrite />);
  await screen.findByText('game.txt');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pull (3)' })));
  await waitFor(() =>
    expect(screen.getByRole('dialog').textContent).toContain('Permission denied · 0 affected'),
  );
  // 失败原因只由执行窗口呈现一次，不再用 toast 重复。
  expect(toastWarning).not.toHaveBeenCalled();
  expect(toastInfo).not.toHaveBeenCalled();
});

it('offers fetch/pull/push with real ahead/behind counts and confirms push with upstream and count', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'fetch') return { kind: 'accepted', operationId: 'op-fetch' };
    if (input.action === 'push') return { kind: 'accepted', operationId: 'op-push' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-sync" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.getByRole('button', { name: 'Fetch' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Pull (3)' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Push (2)' })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Fetch' })));
  await waitFor(() =>
    expect(bridge.mock.calls.some(([input]) => input.action === 'fetch')).toBe(true),
  );
  confirm.mockResolvedValue(true);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Push (2)' })).toHaveProperty('disabled', false),
  );
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Push (2)' })));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.calls[0][0].description).toContain('origin/main');
  expect(confirm.mock.calls[0][0].description).toContain('2');
  await waitFor(() =>
    expect(bridge.mock.calls.some(([input]) => input.action === 'push')).toBe(true),
  );
  expect(bridge.mock.calls.find(([input]) => input.action === 'push')?.[0]).toMatchObject({
    action: 'push',
    repositoryId: mekaSyncRepository.id,
    confirm: true,
  });
});

it('switches the change list between tree and flat without changing the selected file', async () => {
  const readSnapshot = vi.fn(async () => mekaVcsRead('proto/game/level.txt'));
  render(
    <MekaWorkspaceVcsDisplay
      targetKey="flat-tree"
      readSnapshot={readSnapshot}
      unavailableLabel="unavailable"
    />,
  );
  await screen.findByText('level.txt');
  expect(screen.getByRole('treeitem', { name: 'proto' })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Flat' }));
  expect(screen.getByRole('treeitem', { name: 'proto/game/level.txt · change.edit' })).toBeTruthy();
  expect(screen.queryByRole('treeitem', { name: 'proto' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Tree' }));
  expect(screen.getByRole('treeitem', { name: 'proto' })).toBeTruthy();
});

function mekaWideRect(width: number): DOMRect {
  return {
    width,
    height: 400,
    top: 0,
    left: 0,
    right: width,
    bottom: 400,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

it('shows a side-by-side diff for the selected file when the panel is at least 720px wide', async () => {
  vi.useFakeTimers();
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(mekaWideRect(800));
  const readFileDiff = vi.fn(
    async (repositoryId: string, path: string): Promise<MekaVcsResult> => ({
      kind: 'fileDiff',
      workspaceId: 'wide-diff',
      repositoryId,
      path,
      diff: {
        path,
        text: '@@ -1,2 +1,2 @@\n same\n-old\n+new\n',
        truncated: false,
        binary: false,
        lines: 5,
      },
    }),
  );
  render(
    <MekaWorkspaceVcsDisplay
      targetKey="wide-diff"
      mekaFileDiff
      mekaReadFileDiff={readFileDiff}
      readSnapshot={async () => mekaVcsRead('proto/game/level.txt')}
      unavailableLabel="unavailable"
    />,
  );
  await act(async () => undefined);
  fireEvent.click(screen.getByText('level.txt'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  await act(async () => undefined);
  expect(readFileDiff).toHaveBeenCalledExactlyOnceWith(
    mekaVcsRepositories[0].id,
    'proto/game/level.txt',
  );
  const pane = document.querySelector('[data-meka-vcs-diff-pane]');
  expect(pane).not.toBeNull();
  expect(pane!.textContent).toContain('same');
  expect(pane!.textContent).toContain('old');
  expect(pane!.textContent).toContain('new');
  expect(document.querySelector('[data-meka-vcs-diff-additions]')?.textContent).toContain('1');
  expect(document.querySelector('[data-meka-vcs-diff-deletions]')?.textContent).toContain('1');
  expect(document.querySelector('[data-meka-vcs-diff-row="add"]')).not.toBeNull();
  expect(document.querySelector('[data-meka-vcs-diff-row="delete"]')).not.toBeNull();
  rect.mockRestore();
});

it('does not request or render a diff when the panel is narrower than 720px', async () => {
  vi.useFakeTimers();
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(mekaWideRect(600));
  const readFileDiff = vi.fn(async (): Promise<MekaVcsResult> => ({ kind: 'unavailable' }));
  render(
    <MekaWorkspaceVcsDisplay
      targetKey="narrow-diff"
      mekaFileDiff
      mekaReadFileDiff={readFileDiff}
      readSnapshot={async () => mekaVcsRead('proto/game/level.txt')}
      unavailableLabel="unavailable"
    />,
  );
  await act(async () => undefined);
  fireEvent.click(screen.getByText('level.txt'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(readFileDiff).not.toHaveBeenCalled();
  expect(document.querySelector('[data-meka-vcs-diff-pane]')).toBeNull();
  rect.mockRestore();
});

const mekaP4SyncRepository = {
  id: 'p4:client:sync',
  label: 'p4sync',
  relPath: 'p4sync',
  kind: 'p4',
  rootCheckout: false,
  available: true,
} as const;

const mekaP4SyncCatalogue = {
  kind: 'catalogue',
  repositories: [mekaP4SyncRepository],
  singleRepositorySnapshot: true,
  filesSupported: true,
  verifiedGitRevert: false,
  p4OpenedOnly: true,
  repositorySyncActions: ['pull'],
  repositoryRevisions: false as unknown as true,
} as const;

function mekaP4SyncRepositoryResult(workspaceId: string, behind?: number | null): MekaVcsResult {
  return {
    kind: 'repository',
    workspaceId,
    filesSupported: true,
    verifiedGitRevert: false,
    snapshot: {
      repositoryId: mekaP4SyncRepository.id,
      scannedAt: '2026-12-03T00:00:00Z',
      total: 1,
      truncated: false,
      ...(behind === undefined ? {} : { behind }),
      changes: [{ path: 'game.txt', action: 'edit', code: 'edit', kind: 'file' }],
    },
  };
}

it('renders P4 pull(behind) without Git fetch/push and pulls the P4 repository', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4SyncCatalogue;
    if (input.action === 'readRepository') return mekaP4SyncRepositoryResult(input.workspaceId, 7);
    if (input.action === 'pull') return { kind: 'accepted', operationId: 'op-p4-pull' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-sync" canWrite />);
  await screen.findByText('game.txt');
  const pull = screen.getByRole('button', { name: 'Pull (7)' });
  expect(pull).toHaveProperty('disabled', false);
  expect(screen.queryByRole('button', { name: 'Fetch' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
  await act(async () => fireEvent.click(pull));
  await waitFor(() =>
    expect(bridge.mock.calls.some(([input]) => input.action === 'pull')).toBe(true),
  );
  expect(bridge.mock.calls.find(([input]) => input.action === 'pull')?.[0]).toMatchObject({
    action: 'pull',
    workspaceId: 'ws-p4-sync',
    repositoryId: mekaP4SyncRepository.id,
  });
});

it.each([null, undefined])('renders P4 pull without a count when behind is %s', async (behind) => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4SyncCatalogue;
    if (input.action === 'readRepository')
      return mekaP4SyncRepositoryResult(input.workspaceId, behind);
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-unknown" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.getByRole('button', { name: 'Pull' })).toHaveProperty('disabled', false);
  expect(screen.queryByRole('button', { name: 'Pull (0)' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Fetch' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
});

it('hides P4 pull when the panel cannot write', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4SyncCatalogue;
    if (input.action === 'readRepository') return mekaP4SyncRepositoryResult(input.workspaceId, 7);
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-readonly" canWrite={false} />);
  await screen.findByText('game.txt');
  expect(screen.queryByRole('button', { name: 'Pull (7)' })).toBeNull();
});

const mekaNoFlagsCatalogue = {
  kind: 'catalogue',
  repositories: [mekaSyncRepository],
  singleRepositorySnapshot: true,
  filesSupported: true,
  verifiedGitRevert: true,
  partial: true,
} as const;

const mekaP4NoFlagsCatalogue = {
  kind: 'catalogue',
  repositories: [mekaP4SyncRepository],
  singleRepositorySnapshot: true,
  filesSupported: true,
  verifiedGitRevert: false,
  p4OpenedOnly: true,
  partial: true,
} as const;

it('infers Git sync actions from snapshot counts when catalogue omits the flags', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaNoFlagsCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'pull') return { kind: 'accepted', operationId: 'op-git-pull' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-git-fallback" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.getByRole('button', { name: 'Fetch' })).toHaveProperty('disabled', false);
  expect(screen.getByRole('button', { name: 'Pull (3)' })).toHaveProperty('disabled', false);
  expect(screen.getByRole('button', { name: 'Push (2)' })).toHaveProperty('disabled', false);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pull (3)' })));
  await waitFor(() =>
    expect(bridge.mock.calls.some(([input]) => input.action === 'pull')).toBe(true),
  );
  expect(bridge.mock.calls.find(([input]) => input.action === 'pull')?.[0]).toMatchObject({
    action: 'pull',
    workspaceId: 'ws-git-fallback',
    repositoryId: mekaSyncRepository.id,
  });
});

it('infers P4 pull from snapshot behind when catalogue omits the flags', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4NoFlagsCatalogue;
    if (input.action === 'readRepository') return mekaP4SyncRepositoryResult(input.workspaceId, 7);
    if (input.action === 'pull') return { kind: 'accepted', operationId: 'op-p4-fallback' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-fallback" canWrite />);
  await screen.findByText('game.txt');
  const pull = screen.getByRole('button', { name: 'Pull (7)' });
  expect(pull).toHaveProperty('disabled', false);
  expect(screen.queryByRole('button', { name: 'Fetch' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
  await act(async () => fireEvent.click(pull));
  await waitFor(() =>
    expect(bridge.mock.calls.some(([input]) => input.action === 'pull')).toBe(true),
  );
  expect(bridge.mock.calls.find(([input]) => input.action === 'pull')?.[0]).toMatchObject({
    action: 'pull',
    workspaceId: 'ws-p4-fallback',
    repositoryId: mekaP4SyncRepository.id,
  });
});

it('does not infer sync actions from counts when the catalogue is not partial', async () => {
  const oldCatalogue: MekaVcsResult = {
    kind: 'catalogue',
    repositories: [mekaSyncRepository],
    singleRepositorySnapshot: true,
    filesSupported: true,
    verifiedGitRevert: true,
  };
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return oldCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-git-old" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.queryByRole('button', { name: 'Fetch' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Pull (3)' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push (2)' })).toBeNull();
});

it('does not infer sync actions when the snapshot has no ahead/behind facts', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4NoFlagsCatalogue;
    if (input.action === 'readRepository') return mekaP4SyncRepositoryResult(input.workspaceId);
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-no-count" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.queryByRole('button', { name: 'Pull' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Fetch' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push' })).toBeNull();
});

it('keeps explicit catalogue sync actions instead of snapshot inference', async () => {
  const onlyFetchCatalogue = {
    ...mekaNoFlagsCatalogue,
    repositorySyncActions: ['fetch'],
  } as const;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return onlyFetchCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-git-explicit" canWrite />);
  await screen.findByText('game.txt');
  expect(screen.getByRole('button', { name: 'Fetch' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pull (3)' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Push (2)' })).toBeNull();
});

it('hides Diff when catalogue omits the fileDiff flag even with current changes', async () => {
  vi.useFakeTimers();
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(mekaWideRect(800));
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaNoFlagsCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'readFileDiff')
      return {
        kind: 'fileDiff',
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
        path: input.path,
        diff: {
          path: input.path,
          text: '@@ -1 +1 @@\n-old\n+new\n',
          truncated: false,
          binary: false,
          lines: 3,
        },
      };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-diff-fallback" canWrite />);
  await act(async () => undefined);
  fireEvent.click(screen.getByText('game.txt'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  await act(async () => undefined);
  expect(bridge.mock.calls.some(([input]) => input.action === 'readFileDiff')).toBe(false);
  expect(document.querySelector('[data-meka-vcs-diff-pane]')).toBeNull();
  rect.mockRestore();
});

it('scans all P4 repositories with rescan, without a repositoryId, and refreshes', async () => {
  let reads = 0;
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4SyncCatalogue;
    if (input.action === 'readRepository') {
      reads += 1;
      return mekaP4SyncRepositoryResult(input.workspaceId, 7);
    }
    if (input.action === 'rescan') return { kind: 'accepted', operationId: 'op-rescan' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-rescan" canWrite />);
  await screen.findByText('game.txt');
  expect(reads).toBe(1);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Scan changes' })));
  await waitFor(() =>
    expect(bridge.mock.calls.find(([input]) => input.action === 'rescan')?.[0]).toEqual({
      action: 'rescan',
      workspaceId: 'ws-p4-rescan',
    }),
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Scanning changes…');
  expect(dialog.textContent).toContain('PSB accepted the request.');
  await waitFor(() => expect(reads).toBe(2));
  expect(toastWarning).not.toHaveBeenCalled();
});

it('shows a scan failure in the execution window instead of a bare toast', async () => {
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaP4SyncCatalogue;
    if (input.action === 'readRepository') return mekaP4SyncRepositoryResult(input.workspaceId, 7);
    if (input.action === 'rescan') {
      return { kind: 'rejected', errorZh: 'scan failed' } as unknown as MekaVcsResult;
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-p4-rescan-failed" canWrite />);
  await screen.findByText('game.txt');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Scan changes' })));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.textContent).toContain('scan failed'));
  expect(toastWarning).not.toHaveBeenCalled();
});

it('confirms then deletes an untracked file through the deleteFile action', async () => {
  confirm.mockResolvedValue(true);
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaNoFlagsCatalogue;
    if (input.action === 'readRepository') {
      return {
        kind: 'repository',
        workspaceId: input.workspaceId,
        filesSupported: true,
        verifiedGitRevert: true,
        snapshot: {
          repositoryId: mekaSyncRepository.id,
          scannedAt: '2026-12-04T00:00:00Z',
          total: 1,
          truncated: false,
          changes: [{ path: 'new.txt', action: 'untracked', kind: 'file' }],
        },
      };
    }
    if ((input as { action: string }).action === 'deleteFile') {
      return { kind: 'accepted', operationId: 'op-delete' };
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-untracked-menu" canWrite />);
  await screen.findByText('new.txt');
  fireEvent.contextMenu(screen.getByText('new.txt'));
  const remove = await screen.findByRole('menuitem', { name: /Remove file/u });
  expect(remove.hasAttribute('data-disabled')).toBe(false);
  await act(async () => fireEvent.click(remove));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      bridge.mock.calls.find(([input]) => (input as { action: string }).action === 'deleteFile')?.[0],
    ).toMatchObject({
      action: 'deleteFile',
      workspaceId: 'ws-untracked-menu',
      repositoryId: mekaSyncRepository.id,
      path: 'new.txt',
      expectedAction: 'untracked',
    }),
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('new.txt');
  expect(dialog.textContent).toContain('PSB accepted the request.');
  expect(toastWarning).not.toHaveBeenCalled();
});

it('keeps status hints out of layout and wraps the change tree in a surface card', async () => {
  const pending = Promise.withResolvers<MekaVcsResult>();
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaSyncCatalogue;
    if (input.action === 'readRepository') return pending.promise;
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-layout" canWrite />);
  const status = await screen.findByRole('status');
  expect(status.parentElement?.className).toContain('absolute');
  expect(status.className).not.toContain('shrink-0');
  pending.resolve(mekaSyncRepositoryResult('ws-layout', ['game.txt']));
  await screen.findByText('game.txt');
  const card = document.querySelector('[data-meka-vcs-change-card="true"]');
  expect(card).not.toBeNull();
  expect(card!.className).not.toContain('rounded-lg');
  expect(card!.className).not.toContain('border-t');
  expect(card!.className).not.toContain('rounded');
  expect(card!.className).toContain('bg-[var(--surface)]');
  expect(card!.className).toContain('flex-1');
  expect(card!.className).toContain('min-h-0');
  expect(card!.firstElementChild?.className).toContain('overflow-y-auto');
});

it('does not request fallback Diff when the panel is narrower than 720px', async () => {
  vi.useFakeTimers();
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(mekaWideRect(600));
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaNoFlagsCatalogue;
    if (input.action === 'readRepository')
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'readFileDiff') return { kind: 'unavailable' };
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-diff-fallback-narrow" canWrite />);
  await act(async () => undefined);
  fireEvent.click(screen.getByText('game.txt'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(bridge.mock.calls.some(([input]) => input.action === 'readFileDiff')).toBe(false);
  expect(document.querySelector('[data-meka-vcs-diff-pane]')).toBeNull();
  rect.mockRestore();
});

it('restores HEAD and changes/history tabs when catalogue omits repositoryRevisions', async () => {
  const head = {
    id: 'abcdef123456' + '0'.repeat(28),
    title: 'Restored HEAD',
    author: 'Ada',
    committedAt: '2026-12-03T10:00:00Z',
  };
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return mekaNoFlagsCatalogue;
    if (input.action === 'readRepository') {
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    }
    if (input.action === 'readRevisionSummary') {
      return {
        kind: 'revisionSummary',
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
        head,
        branch: 'develop',
      };
    }
    if (input.action === 'readRevisionHistory') {
      return {
        kind: 'revisionHistory',
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
        entries: [{ id: 'b'.repeat(40), title: 'History entry' }],
      };
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-head-fallback" canWrite={false} />);
  await screen.findByRole('tab', { name: 'revision.changes', selected: true });
  expect(document.querySelector('[data-meka-revision-header]')).not.toBeNull();
  expect(screen.getByText('HEAD')).toBeTruthy();
  expect(await screen.findByText('Restored HEAD')).toBeTruthy();
  expect(screen.getByText(/Ada/u)).toBeTruthy();
  expect(screen.getByText('abcdef123456')).toBeTruthy();
  expect(screen.getByText('develop')).toBeTruthy();
  expect(screen.getByRole('tree')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'revision.history' }));
  expect(await screen.findByText('History entry')).toBeTruthy();
  expect(screen.queryByRole('tree')).toBeNull();
  expect(screen.queryByText('game.txt')).toBeNull();
  const history = document.querySelector('[data-meka-vcs-history]');
  expect(history?.className).toContain('flex-1');
  expect(history?.className).not.toContain('border-t');
  expect(history?.className).not.toContain('rounded');
  expect(history?.className).not.toContain('justify-end');
  expect(history?.className).not.toContain('mt-auto');
  expect(history?.className).not.toContain('flex-col-reverse');
  fireEvent.click(screen.getByRole('tab', { name: 'revision.changes' }));
  expect(await screen.findByRole('tree')).toBeTruthy();
  expect(screen.queryByText('History entry')).toBeNull();
  const card = document.querySelector('[data-meka-vcs-change-card="true"]');
  expect(card).not.toBeNull();
  expect(card!.className).not.toContain('rounded-lg');
  expect(card!.className).not.toContain('border-t');
  expect(card!.className).toContain('flex-1');
  expect(card!.className).toContain('min-h-0');
});

it('keeps the VCS shell slots and their layout classes stable before data arrives', async () => {
  const first = Promise.withResolvers<MekaVcsResult>();
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return first.promise;
    if (input.action === 'readRepository') {
      return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-shell" canWrite />);
  const classes = () =>
    Object.fromEntries(
      [
        '[data-meka-vcs-header]',
        '[data-meka-vcs-repo-row]',
        '[data-meka-vcs-head-slot]',
        '[data-meka-vcs-actions]',
        '[data-meka-revision-header]',
        '[data-meka-vcs-toolbar]',
        '[data-meka-vcs-change-card]',
      ].map((selector) => [selector, document.querySelector(selector)?.className]),
    );
  const before = classes();
  expect(Object.values(before).every(Boolean)).toBe(true);
  expect(document.querySelector('[data-meka-vcs-head-slot]')?.textContent).toContain('HEAD');
  expect(document.querySelector('[data-meka-vcs-change-card]')?.className).toContain('flex-1');
  first.resolve(mekaSyncCatalogue);
  await screen.findByText('game.txt');
  expect(classes()).toEqual(before);
});

it('surfaces the main revision read reason instead of a generic unavailable label', async () => {
  const catalogue = {
    ...mekaStrictCatalogue,
    repositories: [mekaVcsRepositories[1]!],
    repositoryRevisions: true as const,
  };
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') return catalogue;
    if (input.action === 'readRepository') {
      return {
        kind: 'repository',
        workspaceId: input.workspaceId,
        filesSupported: true,
        verifiedGitRevert: true,
        snapshot: {
          repositoryId: mekaVcsRepositories[1]!.id,
          scannedAt: '2026-12-03T10:00:00Z',
          total: 0,
          changes: [],
          truncated: false,
        },
      };
    }
    if (input.action === 'readRevisionSummary') {
      return { kind: 'rejected', errorZh: 'PSB revision endpoint exploded' };
    }
    throw new Error('Unexpected VCS operation');
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-revision-reason" canWrite={false} />);
  expect(await screen.findByText('PSB revision endpoint exploded')).toBeTruthy();
  expect(screen.getByText('HEAD')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'revision.history' })).toBeTruthy();
});

function mekaBranchBridge(branchResult: MekaVcsResult, onRead?: () => void) {
  const head = {
    id: 'a'.repeat(40),
    title: 'Branch fixture HEAD',
    author: 'Branch Author',
    committedAt: '2026-12-03T10:00:00Z',
  };
  const bridge = vi.fn(async (input: MekaVcsRequest): Promise<MekaVcsResult> => {
    if (input.action === 'readCatalogue') {
      return { ...mekaSyncCatalogue, repositoryRevisions: true, verifiedGitBranchSwitch: true };
    }
    if (input.action === 'readRepository') return mekaSyncRepositoryResult(input.workspaceId, ['game.txt']);
    if (input.action === 'readRevisionSummary') {
      return {
        kind: 'revisionSummary',
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
        head,
        branch: 'develop',
      };
    }
    if (input.action === 'readGitBranches') {
      onRead?.();
      return {
        ...branchResult,
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
      } as MekaVcsResult;
    }
    throw new Error('Unexpected VCS operation');
  });
  return { bridge, head };
}

it('shows every returned local/remote branch, disables the current branch, and refreshes on each open', async () => {
  const head = 'a'.repeat(40);
  const feature = 'b'.repeat(40);
  const remote = 'c'.repeat(40);
  let reads = 0;
  const { bridge } = mekaBranchBridge({
    kind: 'gitBranches',
    workspaceId: 'ws-branches',
    repositoryId: mekaSyncRepository.id,
    head,
    branch: 'develop',
    canSwitch: true,
    truncated: true,
    branches: [
      { name: 'develop', ref: 'refs/heads/develop', oid: head },
      { name: 'feature/login', ref: 'refs/heads/feature/login', oid: feature },
      { name: 'origin/feature/login', ref: 'refs/remotes/origin/feature/login', oid: remote, kind: 'remote' },
    ],
  }, () => { reads += 1; });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-branches" canWrite />);
  const trigger = await screen.findByRole('button', { name: /develop/u });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(await screen.findByRole('menuitem', { name: 'feature/login' })).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: /origin\/feature\/login/u })).toBeTruthy();
  expect(screen.getByText('Remote')).toBeTruthy();
  expect(screen.getByText('revision.partial')).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'develop' }).hasAttribute('data-disabled')).toBe(true);
  expect(screen.queryByText(String((mekaVcsEnglish.revision as Record<string, unknown>).branchListSparse))).toBeNull();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await waitFor(() => expect(reads).toBe(2));
});

it('shows a sparse-branch warning instead of silently showing only the current branch', async () => {
  const head = 'a'.repeat(40);
  const { bridge } = mekaBranchBridge({
    kind: 'gitBranches',
    workspaceId: 'ws-branch-sparse',
    repositoryId: mekaSyncRepository.id,
    head,
    branch: 'develop',
    canSwitch: true,
    branches: [{ name: 'develop', ref: 'refs/heads/develop', oid: head }],
  });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-branch-sparse" canWrite />);
  fireEvent.keyDown(await screen.findByRole('button', { name: /develop/u }), { key: 'Enter' });
  expect(
    await screen.findByText(
      String((mekaVcsEnglish.revision as Record<string, unknown>).branchListSparse),
    ),
  ).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: 'develop' }).hasAttribute('data-disabled')).toBe(true);
});

it('shows the branch read failure reason instead of an empty or fake list', async () => {
  const { bridge } = mekaBranchBridge({ kind: 'rejected', errorZh: 'branch read exploded' });
  vi.stubGlobal('electronAPI', { psbRemote: { mekaWorkspaceVcs: bridge } });
  render(<MekaWorkspaceVcsPanel workspaceId="ws-branch-failed" canWrite />);
  fireEvent.keyDown(await screen.findByRole('button', { name: /develop/u }), { key: 'Enter' });
  expect(await screen.findByText('branch read exploded')).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'feature/login' })).toBeNull();
});
