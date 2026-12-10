// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { officialCommunityGroupAddress, officialCommunityGroupShareUrl } from '@cindy/maker-shared/official-community-group';
import { CURRENT_CINDY_REGION } from '../../../../shared/brandRegion';
import zhCN from '../../../i18n/locales/zh-CN/common.json';

const mocks = vi.hoisted(() => ({
  auth: { canEnterApp: false, isInitializing: false, isAuthenticated: false, mode: 'signed-out' },
  db: { localDbGateStatus: 'pending', coverHeld: false, startupTarget: 'splash' as string },
  env: { status: 'passed' },
  handoff: {
    brandStageMounted: false,
    phase: 'done',
    branch: null as string | null,
    panelRevealed: true,
    startSignals: {
      brandAssetsReady: true,
      splashExited: true,
      splashExitCompleted: true,
      loginPanelMounted: false,
    },
  },
  reportStartupGateStall: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  openLogsDir: vi.fn(),
  openExternal: vi.fn(),
  requestPublicGroup: vi.fn(),
  isSecondaryWindow: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/features/bots/chatInviteQueue', () => ({ requestPublicGroup: mocks.requestPublicGroup }));
vi.mock('@/lib/secondaryWindow', () => ({ isSecondaryWindow: mocks.isSecondaryWindow }));
vi.mock('@/contexts/AppShellCoverContext', () => ({ useAppShellCover: () => mocks.db }));
vi.mock('@/contexts/EnvCheckContext', () => ({ useEnvCheck: () => mocks.env }));
vi.mock('@/contexts/LoginHandoffContext', () => ({ useLoginHandoff: () => mocks.handoff }));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.error, success: mocks.success } }));

import { StartupLogSupport } from '../StartupLogSupport';
import { parseStartupGateStallSnapshot } from '../../../../shared/startupGateStall';

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: 'zh-CN',
    resources: { 'zh-CN': { translation: zhCN } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.canEnterApp = false;
  mocks.auth.isInitializing = false;
  mocks.auth.isAuthenticated = false;
  mocks.auth.mode = 'signed-out';
  mocks.db.localDbGateStatus = 'pending';
  mocks.db.coverHeld = false;
  mocks.db.startupTarget = 'splash';
  mocks.env.status = 'passed';
  mocks.handoff.brandStageMounted = false;
  mocks.handoff.phase = 'done';
  mocks.handoff.branch = null;
  mocks.handoff.panelRevealed = true;
  mocks.handoff.startSignals.loginPanelMounted = false;
  mocks.openLogsDir.mockResolvedValue({ success: true });
  mocks.openExternal.mockResolvedValue({ success: true });
  mocks.isSecondaryWindow.mockReturnValue(false);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      openLogsDir: mocks.openLogsDir,
      openExternal: mocks.openExternal,
      reportStartupGateStall: mocks.reportStartupGateStall,
    },
  });
});
afterEach(cleanup);

function openSupport() {
  render(<StartupLogSupport />);
  fireEvent.click(screen.getByRole('button', { name: zhCN.logSupport.title }));
}

describe('startup log support', () => {
  it('opens local logs while signed out', async () => {
    openSupport();
    fireEvent.click(screen.getByRole('button', { name: zhCN.settings.about.openLogsDir }));
    await waitFor(() => expect(mocks.openLogsDir).toHaveBeenCalledOnce());
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('reports a failure to open the local log directory', async () => {
    mocks.openLogsDir.mockResolvedValue({ success: false });
    openSupport();
    fireEvent.click(screen.getByRole('button', { name: zhCN.settings.about.openLogsDir }));
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(zhCN.settings.about.openLogsDirError),
    );
  });

  it('offers only the local log action when signed out', () => {
    openSupport();
    const dialog = screen.getByRole('alertdialog');
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([zhCN.settings.about.openLogsDir, zhCN.logSupport.close]);
    expect((window.electronAPI as unknown as Record<string, unknown>).uploadLogsNow).toBeUndefined();
  });

  it('opens the regional group in a browser when startup keeps the app unavailable', async () => {
    mocks.auth.isAuthenticated = true;
    openSupport();
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual([
      zhCN.settings.about.openLogsDir, zhCN.logSupport.openOfficialGroup, zhCN.logSupport.close,
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: zhCN.logSupport.openOfficialGroup }));
    await waitFor(() => expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(officialCommunityGroupShareUrl(CURRENT_CINDY_REGION)));
    expect(mocks.requestPublicGroup).not.toHaveBeenCalled();
    expect((window.electronAPI as unknown as Record<string, unknown>).uploadLogsNow).toBeUndefined();
  });

  it.each([false, true])('routes the group shortcut once the app is ready (secondary window: %s)', (secondaryWindow) => {
    mocks.auth.isAuthenticated = true;
    mocks.isSecondaryWindow.mockReturnValue(secondaryWindow);
    const view = render(<StartupLogSupport />);
    fireEvent.click(screen.getByRole('button', { name: zhCN.logSupport.title }));
    mocks.auth.canEnterApp = true;
    mocks.db.localDbGateStatus = 'ready';
    mocks.db.startupTarget = 'app';
    view.rerender(<StartupLogSupport />);
    fireEvent.click(screen.getByRole('button', { name: zhCN.logSupport.openOfficialGroup }));
    if (secondaryWindow) {
      expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(officialCommunityGroupShareUrl(CURRENT_CINDY_REGION));
      expect(mocks.requestPublicGroup).not.toHaveBeenCalled();
    } else {
      expect(mocks.requestPublicGroup).toHaveBeenCalledExactlyOnceWith(officialCommunityGroupAddress(CURRENT_CINDY_REGION));
      expect(mocks.openExternal).not.toHaveBeenCalled();
    }
  });

  it('hides the startup entry but preserves a user-opened dialog when startup completes', () => {
    const view = render(<StartupLogSupport />);
    fireEvent.click(screen.getByRole('button', { name: zhCN.logSupport.title }));
    mocks.auth.canEnterApp = true;
    mocks.db.localDbGateStatus = 'ready';
    view.rerender(<StartupLogSupport />);
    expect(screen.queryByRole('button', { name: zhCN.logSupport.title })).toBeNull();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: zhCN.logSupport.close }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['pending', 'fatal'])('stays reachable when database state is %s', (state) => {
    mocks.auth.canEnterApp = true;
    mocks.db.localDbGateStatus = state;
    openSupport();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: zhCN.settings.about.openLogsDir }),
    ).toBeTruthy();
  });

  it('stays reachable through startup failure and disappears when the app is ready', () => {
    mocks.auth.canEnterApp = true;
    mocks.db.localDbGateStatus = 'ready';
    mocks.env.status = 'failed';
    const view = render(<StartupLogSupport />);
    expect(screen.getByRole('button', { name: zhCN.logSupport.title })).toBeTruthy();
    mocks.env.status = 'passed';
    view.rerender(<StartupLogSupport />);
    expect(screen.queryByRole('button', { name: zhCN.logSupport.title })).toBeNull();
  });

  it('keeps the entry reachable while the brand stage owns the screen', () => {
    mocks.auth.canEnterApp = true;
    mocks.db.localDbGateStatus = 'ready';
    mocks.handoff.brandStageMounted = true;
    const view = render(<StartupLogSupport />);
    expect(screen.getByRole('button', { name: zhCN.logSupport.title })).toBeTruthy();
    act(() => {
      mocks.handoff.brandStageMounted = false;
    });
    view.rerender(<StartupLogSupport />);
    expect(screen.queryByRole('button', { name: zhCN.logSupport.title })).toBeNull();
  });
});

describe('startup gate stall report', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function signedInWithBrandStageStuck() {
    mocks.auth.canEnterApp = true;
    mocks.auth.isAuthenticated = true;
    mocks.auth.mode = 'cloud';
    mocks.db.localDbGateStatus = 'ready';
    mocks.handoff.brandStageMounted = true;
    mocks.handoff.phase = 'boot';
    mocks.handoff.panelRevealed = false;
  }

  it('reports the gate snapshot once when the startup cover stays past the threshold', () => {
    signedInWithBrandStageStuck();
    render(<StartupLogSupport />);

    act(() => vi.advanceTimersByTime(19_000));
    expect(mocks.reportStartupGateStall).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(60_000));
    expect(mocks.reportStartupGateStall).toHaveBeenCalledOnce();
    expect(mocks.reportStartupGateStall.mock.calls[0][0]).toMatchObject({
      authenticated: true,
      canEnterApp: true,
      envStatus: 'passed',
      localDbGate: 'ready',
      handoffPhase: 'boot',
      handoffBranch: 'none',
      brandStageMounted: true,
      loginPanelMounted: false,
    });
  });

  it.each([
    [
      'the login panel is waiting for the user',
      () => {
        mocks.handoff.brandStageMounted = true;
        mocks.handoff.startSignals.loginPanelMounted = true;
      },
    ],
    [
      'a fullscreen route crash screen is already visible without splash cover',
      () => {
        mocks.auth.canEnterApp = true;
        mocks.auth.isAuthenticated = true;
        mocks.db.localDbGateStatus = 'pending';
        mocks.db.coverHeld = false;
        mocks.db.startupTarget = 'route-error';
        mocks.handoff.brandStageMounted = false;
      },
    ],
    ['startup finishes before the threshold', null],
  ])('does not report when %s', (_label, arrange) => {
    if (arrange) {
      arrange();
      render(<StartupLogSupport />);
    } else {
      signedInWithBrandStageStuck();
      const view = render(<StartupLogSupport />);
      act(() => vi.advanceTimersByTime(5_000));
      mocks.handoff.brandStageMounted = false;
      mocks.handoff.phase = 'done';
      view.rerender(<StartupLogSupport />);
    }

    act(() => vi.advanceTimersByTime(60_000));
    expect(mocks.reportStartupGateStall).not.toHaveBeenCalled();
  });

  it('reports a stuck splash even while the login page is mounted underneath', () => {
    mocks.handoff.brandStageMounted = true;
    mocks.handoff.phase = 'boot';
    mocks.handoff.panelRevealed = false;
    mocks.handoff.startSignals.loginPanelMounted = true;
    render(<StartupLogSupport />);

    act(() => vi.advanceTimersByTime(20_000));
    expect(mocks.reportStartupGateStall).toHaveBeenCalledOnce();
    expect(mocks.reportStartupGateStall.mock.calls[0][0]).toMatchObject({
      handoffPhase: 'boot',
      loginPanelMounted: true,
    });
  });

  it('times the threshold from when waiting begins, not from page load', () => {
    mocks.handoff.brandStageMounted = true;
    mocks.handoff.startSignals.loginPanelMounted = true;
    const view = render(<StartupLogSupport />);
    act(() => vi.advanceTimersByTime(30_000));

    mocks.auth.canEnterApp = true;
    mocks.db.coverHeld = true;
    mocks.handoff.startSignals.loginPanelMounted = false;
    view.rerender(<StartupLogSupport />);
    act(() => vi.advanceTimersByTime(19_000));
    expect(mocks.reportStartupGateStall).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.reportStartupGateStall).toHaveBeenCalledOnce();
    expect(mocks.reportStartupGateStall.mock.calls[0][0]).toMatchObject({
      elapsedMs: 50_000,
      waitingMs: 20_000,
      localDbGate: 'pending',
    });
  });

  it('keeps a report from a day-long session within what main accepts', () => {
    mocks.handoff.brandStageMounted = true;
    mocks.handoff.startSignals.loginPanelMounted = true;
    const view = render(<StartupLogSupport />);
    act(() => vi.advanceTimersByTime(25 * 60 * 60 * 1000));

    mocks.auth.canEnterApp = true;
    mocks.db.coverHeld = true;
    mocks.handoff.startSignals.loginPanelMounted = false;
    view.rerender(<StartupLogSupport />);
    act(() => vi.advanceTimersByTime(20_000));

    expect(mocks.reportStartupGateStall).toHaveBeenCalledOnce();
    const payload = mocks.reportStartupGateStall.mock.calls[0][0];
    expect(parseStartupGateStallSnapshot(payload)).toMatchObject({
      elapsedMs: 24 * 60 * 60 * 1000,
      waitingMs: 20_000,
    });
  });
});
