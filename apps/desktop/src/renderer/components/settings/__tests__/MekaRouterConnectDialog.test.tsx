/**
 * MCPRouter login and registration dialog behavior.
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MekaRouterSettingsView } from '../../../../shared/meka-router';
import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { MekaRouterConnectDialog } from '../MekaRouterConnectDialog';

const settings: MekaRouterSettingsView = {
  configured: false,
  routerUrl: null,
  defaultRouterUrl: 'https://router.example/',
  routerUsername: null,
  mekaDesignConfigured: false,
  mekaDesignUrl: null,
  mekaDesignConflict: false,
  mekaDesignConflictId: null,
};

describe('MekaRouterConnectDialog', () => {
  const connect = vi.fn(async () => undefined);
  const register = vi.fn(async () => undefined);
  const get = vi.fn<() => Promise<MekaRouterSettingsView>>();

  beforeEach(() => {
    __testing.reset();
    vi.clearAllMocks();
    get.mockReset().mockResolvedValue(settings);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaSettings: { router: { connect, register, get } } },
    });
  });

  it('keeps Tab navigation inside the dialog instead of reaching the app-level blocker', async () => {
    const globalTabBlocker = vi.fn((event: KeyboardEvent) => event.preventDefault());
    window.addEventListener('keydown', globalTabBlocker);
    render(
      <MekaRouterConnectDialog
        open
        settings={settings}
        onOpenChange={vi.fn()}
        onConnected={vi.fn()}
      />,
    );

    fireEvent.keyDown(await screen.findByLabelText('settings.meka.router.url'), { key: 'Tab' });
    expect(globalTabBlocker).not.toHaveBeenCalled();
    window.removeEventListener('keydown', globalTabBlocker);
  });

  it('switches to registration and connects with the returned account session', async () => {
    const onOpenChange = vi.fn();
    const onConnected = vi.fn(async () => undefined);
    render(
      <MekaRouterConnectDialog
        open
        settings={settings}
        onOpenChange={onOpenChange}
        onConnected={onConnected}
      />,
    );

    expect(await screen.findByText('settings.meka.router.loginDescription')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'settings.meka.router.register' }));
    expect(screen.getByText('settings.meka.router.registerDescription')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('settings.meka.router.username'), {
      target: { value: 'new-user' },
    });
    fireEvent.change(screen.getByLabelText('settings.meka.router.password'), {
      target: { value: 'secret-password' },
    });
    fireEvent.change(screen.getByLabelText('settings.meka.router.confirmPassword'), {
      target: { value: 'secret-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'settings.meka.router.registerSubmit' }));

    await waitFor(() =>
      expect(register).toHaveBeenCalledWith({
        routerUrl: 'https://router.example/',
        username: 'new-user',
        password: 'secret-password',
      }),
    );
    expect(connect).not.toHaveBeenCalled();
    expect(onConnected).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('waits for current settings and offers refresh instead of opening the credentials form while migration is pending', async () => {
    get.mockResolvedValueOnce({ ...settings, connectionUnavailable: 'owner-claim-pending' });
    render(<MekaRouterConnectDialog open settings={settings} onOpenChange={vi.fn()} onConnected={vi.fn()} />);

    expect(screen.getByRole('status').textContent).toBe('ccAgent.common.loading');
    expect(screen.queryByLabelText('settings.meka.router.password')).toBeNull();

    await screen.findByText('settings.meka.router.unavailable.owner-claim-pending');
    expect(screen.queryByLabelText('settings.meka.router.password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'settings.meka.router.refresh' }));

    expect(await screen.findByLabelText('settings.meka.router.password')).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('allows deliberate sign-in for a legacy connection that requires manual recovery', async () => {
    get.mockResolvedValueOnce({
      ...settings,
      connectionUnavailable: 'legacy-reconnect-required',
      routerUsername: 'legacy-user',
    });
    render(<MekaRouterConnectDialog open settings={null} onOpenChange={vi.fn()} onConnected={vi.fn()} />);

    await screen.findByText('settings.meka.router.unavailable.legacy-reconnect-required');
    expect(screen.getByLabelText<HTMLInputElement>('settings.meka.router.username').value).toBe('legacy-user');
    expect(screen.getByLabelText('settings.meka.router.password')).toBeTruthy();
  });

  it('discards settings arriving after an owner change or after the dialog closes and reopens', async () => {
    let resolveFirst!: (value: MekaRouterSettingsView) => void;
    let resolveSecond!: (value: MekaRouterSettingsView) => void;
    get.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
    get.mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    get.mockResolvedValueOnce({ ...settings, routerUsername: 'current-user' });
    const onOpenChange = vi.fn();
    const onConnected = vi.fn();
    const { rerender } = render(
      <MekaRouterConnectDialog open settings={settings} onOpenChange={onOpenChange} onConnected={onConnected} />,
    );

    act(() => setDataOwnerGeneration('new-owner'));
    rerender(<MekaRouterConnectDialog open={false} settings={settings} onOpenChange={onOpenChange} onConnected={onConnected} />);
    rerender(<MekaRouterConnectDialog open settings={settings} onOpenChange={onOpenChange} onConnected={onConnected} />);
    await screen.findByLabelText('settings.meka.router.username');
    await act(async () => {
      resolveFirst({ ...settings, routerUsername: 'previous-owner' });
      resolveSecond({ ...settings, routerUsername: 'closed-dialog' });
    });

    expect(screen.getByLabelText<HTMLInputElement>('settings.meka.router.username').value).toBe('current-user');
  });
});
