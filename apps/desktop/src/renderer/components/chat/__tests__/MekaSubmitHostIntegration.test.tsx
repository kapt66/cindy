// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：真实 preload、Composer 卡位和历史回执槽；验证宿主动作、回退和回执隔离。
 * - Bug／规则依据：宿主卡片优先、回执只读、IPC 按账号代次隔离、所有目录的译文可用。
 * - 现有覆盖缺口：单独测试底卡时用假的 preload，无法覆盖通道接线及同一会话两类卡片的优先级。
 * - 最小失败输入：同时存在旧卡和宿主草稿，或旧账号的回执推送在切换后到达。
 * - tier：unit，真实 React 组件和 preload，Electron IPC 端口在内存中模拟。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { __resetGhostCardStoreForTest, ingestCardPush } from '@/cindy-brain/ghostCardStore';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { markMekaSubmitCard } from '../../../../shared/mekaSubmitCard';
import {
  MEKA_HOST_SUBMIT_ACTION_CHANNEL, MEKA_HOST_SUBMIT_GET_CHANNEL, MEKA_HOST_SUBMIT_LOG_EVENT,
  MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, MEKA_HOST_SUBMIT_UPDATED_EVENT,
  type MekaHostSubmitReceiptsResult, type MekaHostSubmitRunView, type MekaSubmitStatusResult,
} from '../../../../shared/mekaHostSubmit';
import { getMekaSubmitMounts, MekaSubmitComposerCard } from '../MekaSubmitComposerCard';
import { MekaHostSubmitHistoryReceipts, MessageStream } from '../MessageStream';
import { getMekaHostSubmitBridge } from '@/features/meka-submit/mekaHostSubmitBridge';
import { bindSharedTaskPushOwner, resetRemoteDataOwnerPushFence } from '@/lib/remoteDataOwnerPushFence';
import { sharedTaskHostPeer } from '@cindy/device-link';

const mekaIpc = vi.hoisted(() => ({
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  expose: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mekaIpc.expose },
  webUtils: { getPathForFile: vi.fn() },
  ipcRenderer: {
    sendSync: (channel: string) => channel === 'get-app-display-version-info' ? { display: '0.0.0', detail: 'test' } : undefined,
    send: vi.fn(),
    invoke: mekaIpc.invoke,
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const listeners = mekaIpc.listeners.get(channel) ?? new Set();
      listeners.add(listener);
      mekaIpc.listeners.set(channel, listeners);
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      mekaIpc.listeners.get(channel)?.delete(listener);
    },
  },
}));

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('../GhostToolCard', async importOriginal => ({
  ...await importOriginal<typeof import('../GhostToolCard')>(),
  GhostToolCard: () => <div>Legacy submission card</div>,
  MekaFlowHtmlBody: () => <div>Legacy submission details</div>,
}));

let mekaPreload: NonNullable<Window['electronAPI']['mekaHostSubmit']>;
const mekaOwner = { dataOwnerId: 'owner1', ownerGeneration: 7 };
const mekaSession = 'session-1';

beforeAll(async () => {
  await import('../../../../preload/preload');
  mekaPreload = mekaIpc.expose.mock.calls.find(([name]) => name === 'electronAPI')?.[1].mekaHostSubmit;
});

afterEach(() => {
  cleanup();
  __resetGhostCardStoreForTest();
  vi.unstubAllGlobals();
  mekaIpc.invoke.mockReset();
});

function mekaRun(overrides: Partial<MekaHostSubmitRunView> = {}): MekaHostSubmitRunView {
  return {
    runId: 'run-1', sessionId: mekaSession, revision: 4, status: 'ready', drilldown: 'none',
    ticket: { key: 'SAGA-12', title: 'Update scene', source: 'branch' }, ticketCandidates: [],
    targets: [], reviewers: [], reviewerCandidates: [], gitType: null, gitAllowedTypes: [],
    brief: '', summary: 'Native submission summary', analysis: null, missingItems: [], canConfirm: true,
    executionLogs: [], failure: null, receipt: null, createdAt: 100, updatedAt: 200,
    ...overrides,
  };
}

function mekaEmit(channel: string, payload: object) {
  for (const listener of mekaIpc.listeners.get(channel) ?? []) {
    listener({ sender: { invoke: vi.fn() } }, payload);
  }
}

function mekaMountPreload() {
  setDataOwnerGeneration(mekaOwner.dataOwnerId, mekaOwner.ownerGeneration);
  vi.stubGlobal('electronAPI', {
    mekaHostSubmit: mekaPreload, onSelectionContextMenuAddToChat: () => () => {},
  });
}

function mekaReceipt(summary: string, run: Partial<MekaHostSubmitRunView> = {}) {
  return mekaRun({ status: 'completed', receipt: {
    status: 'completed', jiraKey: 'SAGA-12', jiraLabel: 'SAGA-12 · Update scene', summary,
    trackingUrl: 'https://psb.example.test/submissions/SAGA-12', reviewers: [], targets: [],
  }, ...run });
}

function mekaLegacyCard() {
  ingestCardPush({
    callId: 'legacy-call', ghostId: 'meka-submit', sessionId: mekaSession, toolUseId: null, height: 100,
    html: markMekaSubmitCard('<button data-ghost-action="submit">Legacy</button>', {
      runId: 'legacy-run', startedAt: 1, phase: 'active',
    }),
  });
}

describe('Meka submit host integration', () => {
  it('prioritizes the native card and forwards revision-bound actions through the real preload', async () => {
    mekaMountPreload();
    mekaLegacyCard();
    let completeGet!: (result: MekaSubmitStatusResult) => void;
    mekaIpc.invoke.mockImplementation(async channel => channel === MEKA_HOST_SUBMIT_GET_CHANNEL
      ? new Promise(resolve => { completeGet = resolve; })
      : { ok: true, run: mekaRun({ revision: 5, status: 'executing' }) });
    const { unmount } = render(<MekaSubmitComposerCard sessionId={mekaSession} />);
    expect(screen.queryByText('Legacy submission card')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    await act(async () => {});
    expect(screen.queryByText('Legacy submission card')).toBeNull();
    await act(async () => completeGet({ ok: true, run: mekaRun() }));
    const confirm = await screen.findByRole('button', { name: 'Confirm and submit' });
    expect(screen.getByText('Native submission summary')).toBeTruthy();
    expect(screen.queryByText('Legacy submission card')).toBeNull();
    expect(mekaIpc.invoke).toHaveBeenCalledWith(MEKA_HOST_SUBMIT_GET_CHANNEL, { sessionId: mekaSession, ownerGeneration: 7 });
    await act(async () => fireEvent.click(confirm));
    expect(mekaIpc.invoke).toHaveBeenCalledWith(MEKA_HOST_SUBMIT_ACTION_CHANNEL, {
      sessionId: mekaSession, ownerGeneration: 7, runId: 'run-1', revision: 4, action: { type: 'confirm_execute' },
    });
    const log = { sessionId: mekaSession, runId: 'run-1', revision: 5, line: { at: 300, level: 'info', text: 'Host log line' } };
    act(() => mekaEmit(MEKA_HOST_SUBMIT_LOG_EVENT, { ...log, ownerStamp: { ...mekaOwner, ownerGeneration: 6 } }));
    expect(screen.queryByText('Host log line')).toBeNull();
    act(() => mekaEmit(MEKA_HOST_SUBMIT_LOG_EVENT, { ...log, ownerStamp: mekaOwner }));
    expect(within(screen.getByRole('log')).getByText('Host log line')).toBeTruthy();
    unmount();
    expect(mekaIpc.listeners.get(MEKA_HOST_SUBMIT_UPDATED_EVENT)?.size).toBe(0);
    expect(mekaIpc.listeners.get(MEKA_HOST_SUBMIT_LOG_EVENT)?.size).toBe(0);
  });

  it.each([true, false])('keeps the legacy card when there is no native run (bridge installed: %s)', async available => {
    if (available) mekaMountPreload();
    else vi.stubGlobal('electronAPI', {});
    let completeGet!: (result: MekaSubmitStatusResult) => void;
    mekaIpc.invoke.mockImplementationOnce(() => new Promise(resolve => { completeGet = resolve; }));
    mekaLegacyCard();
    const { mekaHostSubmitEligible, mekaSubmitDock } = getMekaSubmitMounts({
      session: { id: mekaSession, mekaProjectId: 'project-1' }, sessionId: mekaSession,
      readOnly: false, mekaHasHostBridge: Boolean(getMekaHostSubmitBridge()),
    });
    await act(async () => { render(<MekaSubmitComposerCard sessionId={mekaSession}
      mekaHostSubmitEligible={mekaHostSubmitEligible} allowLegacyFallback={mekaSubmitDock} />); });
    if (available) {
      expect(screen.queryByText('Legacy submission card')).toBeNull();
      await act(async () => completeGet({ ok: true, run: null }));
    }
    expect(screen.getByText('Legacy submission card')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
  });

  it.each([
    { name: 'an identity failure', result: { ok: false, failure: {
      code: 'identity_unavailable', message: 'Submission identity unavailable',
      recoverable: true, outcomeKnown: true, nextActions: [],
    } } satisfies MekaSubmitStatusResult },
    { name: 'a response missing run', result: { ok: true } },
  ])('keeps the legacy card hidden after $name and opens the native card on a current push', async ({ result }) => {
    mekaMountPreload();
    mekaLegacyCard();
    mekaIpc.invoke.mockResolvedValueOnce(result);
    await act(async () => { render(<MekaSubmitComposerCard sessionId={mekaSession} />); });
    expect(mekaIpc.invoke).toHaveBeenCalledExactlyOnceWith(MEKA_HOST_SUBMIT_GET_CHANNEL, {
      sessionId: mekaSession, ownerGeneration: 7,
    });
    expect(screen.queryByText('Legacy submission card')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: mekaRun(), ownerStamp: mekaOwner }));
    expect(screen.getByRole('button', { name: 'Confirm and submit' })).toBeTruthy();
    expect(screen.queryByText('Legacy submission card')).toBeNull();
  });

  it.each([
    { kind: 'PSB without a Meka project', session: { remoteHostId: 'psb:workspace-session' }, native: true },
    { kind: 'Meka on MCPR', session: { remoteHostId: 'mcpr:backend-session', mekaProjectId: 'project-1' }, native: true },
    { kind: 'ordinary local', session: {}, native: false },
  ])('mounts the correct submit surfaces for a $kind session', async ({ session, native }) => {
    mekaMountPreload();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    if (native) mekaLegacyCard();
    mekaIpc.invoke.mockImplementation(async channel => channel === MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL
      ? { ok: true, receipts: [mekaReceipt('Mounted persisted receipt')] }
      : { ok: true, run: mekaRun() });
    const mounts = getMekaSubmitMounts({ session: { id: mekaSession, ...session }, sessionId: mekaSession,
      readOnly: false, mekaHasHostBridge: Boolean(getMekaHostSubmitBridge()) });
    await act(async () => { render(<>
      <MekaSubmitComposerCard sessionId={mekaSession} mekaHostSubmitEligible={mounts.mekaHostSubmitEligible}
        allowLegacyFallback={mounts.mekaSubmitDock} />
      <MessageStream sessionId={mekaSession} messages={[]} workingDir="" historyLoaded ownsHardwareScrollActions={false} {...mounts} />
    </>); });
    if (native) {
      expect(screen.getByRole('button', { name: 'Confirm and submit' })).toBeTruthy();
      expect(screen.getByText('Mounted persisted receipt')).toBeTruthy();
      expect(mekaIpc.invoke).toHaveBeenCalledWith(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: mekaSession, ownerGeneration: 7 });
    } else {
      expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Submission receipt' })).toBeNull();
      expect(mekaIpc.invoke.mock.calls.some(([channel]) => channel === MEKA_HOST_SUBMIT_GET_CHANNEL
        || channel === MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL)).toBe(false);
    }
    expect(screen.queryByText('Legacy submission card')).toBeNull();
  });

  it('loads persisted receipts through preload and merges a newer live receipt by run ID', async () => {
    mekaMountPreload();
    const savedReceipt = mekaReceipt('Persisted receipt', { runId: 'saved-run' });
    let completeRead!: (result: MekaHostSubmitReceiptsResult) => void;
    mekaIpc.invoke.mockImplementationOnce(() => new Promise(resolve => { completeRead = resolve; }));
    const { unmount } = render(<MekaHostSubmitHistoryReceipts sessionId={mekaSession} />);
    expect(mekaIpc.invoke).toHaveBeenCalledExactlyOnceWith(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, {
      sessionId: mekaSession, ownerGeneration: 7,
    });
    const live = mekaReceipt('Live receipt', { revision: 5 });
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: live, ownerStamp: mekaOwner }));
    await act(async () => completeRead({ ok: true, receipts: [savedReceipt, mekaReceipt('Older version')] }));
    expect(screen.getByText('Persisted receipt')).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Submission receipt' })).toHaveLength(2);
    expect(screen.queryByText('Older version')).toBeNull();
    const receipt = screen.getByText('Live receipt').closest('section')!;
    expect(within(receipt).queryByRole('button')).toBeNull();
    expect(within(receipt).getByRole('link', { name: 'Track in PSB' }).getAttribute('href'))
      .toBe('https://psb.example.test/submissions/SAGA-12');
    unmount();
    expect(mekaIpc.listeners.get(MEKA_HOST_SUBMIT_UPDATED_EVENT)?.size).toBe(0);
  });

  it('clears history across session and account changes and drops in-flight responses from either scope', async () => {
    mekaMountPreload();
    const firstReceipt = mekaReceipt('Old account receipt');
    const secondSession = 'session-2';
    let completeFirstRead!: (result: MekaHostSubmitReceiptsResult) => void;
    let completeReopenedRead!: (result: MekaHostSubmitReceiptsResult) => void;
    mekaIpc.invoke
      .mockImplementationOnce(() => new Promise(resolve => { completeFirstRead = resolve; }))
      .mockResolvedValueOnce({ ok: true, receipts: [] })
      .mockImplementationOnce(() => new Promise(resolve => { completeReopenedRead = resolve; }))
      .mockResolvedValueOnce({ ok: true, receipts: [mekaReceipt('New account receipt')] });
    const { rerender } = render(<MekaHostSubmitHistoryReceipts sessionId={mekaSession} />);
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: firstReceipt, ownerStamp: mekaOwner }));
    expect(screen.getByText('Old account receipt')).toBeTruthy();
    await act(async () => rerender(<MekaHostSubmitHistoryReceipts sessionId={secondSession} />));
    expect(screen.queryByText('Old account receipt')).toBeNull();
    rerender(<MekaHostSubmitHistoryReceipts sessionId={mekaSession} />);
    await act(async () => completeFirstRead({ ok: true, receipts: [firstReceipt] }));
    expect(screen.queryByText('Old account receipt')).toBeNull();
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: firstReceipt, ownerStamp: mekaOwner }));
    expect(screen.getByText('Old account receipt')).toBeTruthy();
    const nextOwner = { dataOwnerId: 'owner2', ownerGeneration: 8 };
    await act(async () => setDataOwnerGeneration(nextOwner.dataOwnerId, nextOwner.ownerGeneration));
    await act(async () => completeReopenedRead({ ok: true, receipts: [firstReceipt] }));
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: firstReceipt, ownerStamp: mekaOwner }));
    expect(screen.queryByText('Old account receipt')).toBeNull();
    expect(screen.getByText('New account receipt')).toBeTruthy();
    expect(mekaIpc.invoke.mock.calls).toEqual([
      [MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: mekaSession, ownerGeneration: 7 }],
      [MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: secondSession, ownerGeneration: 7 }],
      [MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: mekaSession, ownerGeneration: 7 }],
      [MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: mekaSession, ownerGeneration: 8 }],
    ]);
  });

  it('keeps live receipts available when the first read returns a structured error', async () => {
    mekaMountPreload();
    mekaIpc.invoke.mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL', message: 'Read failed' } });
    await act(async () => { render(<MekaHostSubmitHistoryReceipts sessionId={mekaSession} />); });
    expect(screen.queryByRole('region', { name: 'Submission receipt' })).toBeNull();
    act(() => mekaEmit(MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: mekaReceipt('Live after read failure'), ownerStamp: mekaOwner }));
    expect(screen.getByText('Live after read failure')).toBeTruthy();
  });

  it('allows agentDeviceId (shared/remote execution provider) on local host and enables read-only remote mounts', () => {
    const localSharedProvider = getMekaSubmitMounts({
      session: { id: mekaSession, mekaProjectId: 'saga2', remoteHostId: null, agentDeviceId: 'share:5da7da8c' },
      sessionId: mekaSession,
      readOnly: false,
      remoteDeviceId: null,
      mekaHasHostBridge: true,
      mekaHasRemoteBridge: true,
    });
    expect(localSharedProvider).toEqual({
      mekaSubmitDock: true,
      mekaHostSubmitEligible: true,
      mekaHostSubmitReadOnly: false,
    });

    const sharedGuest = getMekaSubmitMounts({
      session: { id: mekaSession, mekaProjectId: 'saga2', remoteHostId: null, agentDeviceId: 'share:5da7da8c' },
      sessionId: mekaSession,
      readOnly: false,
      remoteDeviceId: sharedTaskHostPeer('share-1', 'host-device'),
      mekaHasHostBridge: true,
      mekaHasRemoteBridge: true,
    });
    expect(sharedGuest).toEqual({
      mekaSubmitDock: false,
      mekaHostSubmitEligible: true,
      mekaHostSubmitReadOnly: true,
    });
  });

  it('renders read-only active drafts, live remote updates, and receipts over device-link without exposing write actions', async () => {
    resetRemoteDataOwnerPushFence();
    setDataOwnerGeneration(mekaOwner.dataOwnerId, mekaOwner.ownerGeneration);
    const remotePeer = sharedTaskHostPeer('share-1', 'host-device');
    const remoteHostStamp = { dataOwnerId: 'remote-owner', ownerGeneration: 1 };
    bindSharedTaskPushOwner(remotePeer, remoteHostStamp.dataOwnerId);
    const remoteListeners = new Set<(push: { deviceId: string; channel: string; payload: unknown; ownerStamp?: unknown }, localOwnerStamp?: unknown) => void>();
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string, args: unknown[]) => {
      const req = args[0] as { op: string };
      if (channel === MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL && req.op === 'get') {
        return { ok: true, run: mekaRun({ drilldown: 'ticket', summary: 'Remote draft summary' }) };
      }
      if (channel === MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL && req.op === 'receipts') {
        return { ok: true, receipts: [mekaReceipt('Remote persisted receipt')] };
      }
      throw new Error('Unexpected channel');
    });
    vi.stubGlobal('electronAPI', {
      deviceLink: {
        invoke: remoteInvoke,
        onRemotePush: (cb: (push: { deviceId: string; channel: string; payload: unknown; ownerStamp?: unknown }, localOwnerStamp?: unknown) => void) => {
          remoteListeners.add(cb);
          return () => remoteListeners.delete(cb);
        },
      },
    });

    await act(async () => {
      render(<>
        <MekaSubmitComposerCard sessionId={mekaSession} mekaHostSubmitEligible allowLegacyFallback={false}
          remoteDeviceId={remotePeer} mekaHostSubmitReadOnly />
        <MekaHostSubmitHistoryReceipts sessionId={mekaSession} remoteDeviceId={remotePeer} />
      </>);
    });

    expect(remoteInvoke).toHaveBeenCalledWith(remotePeer, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, [{ op: 'get', sessionId: mekaSession }]);
    expect(remoteInvoke).toHaveBeenCalledWith(remotePeer, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, [{ op: 'receipts', sessionId: mekaSession }]);
    expect(screen.getByText('Remote draft summary')).toBeTruthy();
    expect(screen.getByText('Remote persisted receipt')).toBeTruthy();
    expect(screen.getByText('Read-only view. Only the task host can edit or confirm submission.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel submission' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

    // Live remote push updates the active draft and appends a new receipt.
    const liveReceipt = mekaReceipt('Live remote receipt', { runId: 'run-live-2', revision: 12, createdAt: 90, updatedAt: 200 });
    act(() => {
      for (const listener of remoteListeners) {
        listener({
          deviceId: remotePeer,
          channel: MEKA_HOST_SUBMIT_UPDATED_EVENT,
          payload: { sessionId: mekaSession, run: mekaRun({ revision: 5, summary: 'Updated remote summary' }) },
          ownerStamp: remoteHostStamp,
        }, mekaOwner);
        listener({
          deviceId: remotePeer,
          channel: MEKA_HOST_SUBMIT_UPDATED_EVENT,
          payload: { sessionId: mekaSession, run: liveReceipt },
          ownerStamp: remoteHostStamp,
        }, mekaOwner);
      }
    });
    expect(screen.getByText('Updated remote summary')).toBeTruthy();
    expect(screen.getByText('Live remote receipt')).toBeTruthy();
  });

  it('degrades silently when an older host rejects meka-host-submit:remote-read', async () => {
    const remotePeer = sharedTaskHostPeer('share-old', 'old-host');
    vi.stubGlobal('electronAPI', {
      deviceLink: {
        invoke: vi.fn(async () => { throw new Error('[CHANNEL_NOT_ALLOWED] unsupported'); }),
        onRemotePush: () => () => undefined,
      },
    });
    setDataOwnerGeneration(mekaOwner.dataOwnerId, mekaOwner.ownerGeneration);
    await act(async () => {
      render(<MekaSubmitComposerCard sessionId={mekaSession} mekaHostSubmitEligible allowLegacyFallback={false}
        remoteDeviceId={remotePeer} mekaHostSubmitReadOnly />);
    });
    expect(screen.queryByRole('region', { name: 'Submission flow' })).toBeNull();
  });

  it('loads all 13 common catalogs with the same host submit keys and interpolation tokens', () => {
    const localeIds = ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'pt-BR', 'pt-PT', 'zh-CN', 'zh-Hans-x-lzh', 'zh-Hant-x-lzh', 'zh-TW'];
    const localeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../i18n/locales');
    const readCatalog = (locale: string): Record<string, string> =>
      JSON.parse(readFileSync(resolve(localeRoot, locale, 'common.json'), 'utf8')).mekaHostSubmit;
    const en = readCatalog('en');
    const keys = Object.keys(en).sort();
    expect(keys).toHaveLength(62);
    const tokens = (copy: string) => [...copy.matchAll(/{{\s*(\w+)\s*}}/g)].map(match => match[1]).sort();
    for (const locale of localeIds) {
      const catalog = readCatalog(locale);
      expect(Object.keys(catalog).sort(), locale).toEqual(keys);
      for (const key of keys) {
        expect(catalog[key]!.trim(), `${locale}.${key}`).not.toBe('');
        expect(tokens(catalog[key]!), `${locale}.${key}`).toEqual(tokens(en[key]!));
      }
    }
  });
});
