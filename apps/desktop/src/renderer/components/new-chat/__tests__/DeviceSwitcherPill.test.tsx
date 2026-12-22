// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const directory = vi.hoisted(() => ({ devices: [] as Partial<DeviceLinkDeviceView>[] }));
vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkDeviceList: () => directory.devices,
}));

import { DeviceSwitcherPill } from '../DeviceSwitcherPill';
import type { SelectableDevice } from '@/hooks/useControllableDevices';

afterEach(() => {
  cleanup();
  directory.devices = [];
});

const CHANNEL_ROWS = [
  'ccAgent.sidebar.machineSwitcher.localMachinenewChat.deviceSwitcher.localHint',
  'remoteWorkspace.sidebar.titleremoteWorkspace.picker.channelHint',
];

function renderPill(overrides: Partial<Parameters<typeof DeviceSwitcherPill>[0]> = {}) {
  const onChange = vi.fn();
  const onOpenChange = vi.fn();
  const onPsbRemoteSelect = vi.fn();
  render(
    <DeviceSwitcherPill
      devices={[]}
      value={null}
      onChange={onChange}
      open
      onOpenChange={onOpenChange}
      onPsbRemoteSelect={onPsbRemoteSelect}
      {...overrides}
    />,
  );
  return { onChange, onOpenChange, onPsbRemoteSelect };
}

describe('DeviceSwitcherPill remote-workspace channel', () => {
  it('lists local and PSB channels without an MCPRouter callback', () => {
    const { onPsbRemoteSelect, onOpenChange } = renderPill();

    const rows = screen.getAllByTestId('create-agent-device-option');
    expect(rows.map((row) => row.textContent)).toEqual(CHANNEL_ROWS);
    const channelRow = rows.find(
      (row) => row.textContent?.includes('remoteWorkspace.sidebar.title'),
    );
    expect(channelRow).toBeTruthy();
    fireEvent.click(channelRow!);
    expect(onPsbRemoteSelect).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows the remote project entry on the compatibility track or for a restored selection', () => {
    const onMcpRemoteSelect = vi.fn();
    const { unmount } = render(<DeviceSwitcherPill devices={[]} value={null} onChange={vi.fn()}
      open onOpenChange={vi.fn()} onMcpRemoteSelect={onMcpRemoteSelect} />);
    fireEvent.click(screen.getByRole('radio', { name: /remoteProject.title/ }));
    expect(onMcpRemoteSelect).toHaveBeenCalledOnce();
    unmount();
    renderPill({ mcprSelected: true });
    expect(screen.getByRole('radio', { name: /remoteProject.title/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('shows the personal project and shared workspace as distinct PSB channels', () => {
    const onPsbProjectSelect = vi.fn();
    const { onPsbRemoteSelect } = renderPill({ onPsbProjectSelect });
    fireEvent.click(screen.getByRole('radio', { name: /remoteProject.title/ }));
    fireEvent.click(screen.getByRole('radio', { name: /remoteWorkspace.sidebar.title/ }));
    expect(onPsbProjectSelect).toHaveBeenCalledOnce();
    expect(onPsbRemoteSelect).toHaveBeenCalledOnce();
    expect(screen.getByRole('radiogroup').textContent).not.toMatch(/mcpr/iu);
  });

  it('shows the channel as the current location when selected', () => {
    renderPill({ psbSelected: true });
    expect(screen.getByTestId('create-agent-device-pill').getAttribute('aria-label')).toContain(
      'remoteWorkspace.sidebar.title',
    );
  });

  it('exposes the position channels as a single-choice radiogroup with a checked option', () => {
    renderPill({
      devices: [{ deviceId: 'device-a', name: 'Device A', platform: null, online: true }],
      value: 'device-a',
    });
    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-label')).toBe('newChat.deviceSwitcher.label');
    const options = screen.getAllByRole('radio');
    expect(options).toHaveLength(3);
    expect(options.filter((option) => option.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    const selected = options.find((option) => option.getAttribute('aria-checked') === 'true');
    expect(selected?.textContent).toContain('Device A');
  });

  it('keeps an offline device in the group but marks it aria-disabled', () => {
    renderPill({
      devices: [{ deviceId: 'device-a', name: 'Device A', platform: null, online: false }],
    });
    const offline = screen
      .getAllByRole('radio')
      .find((option) => option.textContent?.includes('Device A'));
    expect(offline?.getAttribute('aria-disabled')).toBe('true');
    expect(offline?.hasAttribute('disabled')).toBe(true);
  });
});

const PEERS: SelectableDevice[] = [
  { deviceId: 'peer-1', name: 'cindy-dash-us-desktop-99be44', platform: 'linux', online: false },
  { deviceId: 'peer-2', name: 'dashflow', platform: 'darwin', online: false },
  { deviceId: 'peer-3', name: 'Dash Macbook Pro', platform: 'darwin', online: false },
  { deviceId: 'peer-4', name: 'Mac mini', platform: 'darwin', online: true },
  { deviceId: 'peer-5', name: 'Studio', platform: 'darwin', online: true },
];

describe('DeviceSwitcherPill', () => {
  it('shows the selected development instance and sends its original ID and name', () => {
    const release = { ...PEERS[3], deviceId: 'release-fixture', name: 'Workstation' };
    const development = { ...release, deviceId: 'dev-fixture' };
    directory.devices = [
      { ...release, appVersion: '0.1.190' },
      { ...development, appVersion: '0.0.0' },
    ];
    const onChange = vi.fn();
    render(<DeviceSwitcherPill devices={[release, development]} value={development.deviceId}
      onChange={onChange} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId('create-agent-device-pill').getAttribute('aria-label')).toContain('v0.0.0 · DEV');
    fireEvent.click(screen.getByRole('button', { name: /Workstation.*v0\.0\.0.*DEV.*onlineHint/ }));
    expect(onChange).toHaveBeenCalledWith(development.deviceId, development.name);
  });

  it('renders local machine first, then online peers by recency/name, then offline peers disabled', () => {
    render(
      <DeviceSwitcherPill
        devices={PEERS}
        lastUsedAtByDeviceId={{
          'peer-3': 9000,
          'peer-5': 5000,
          'peer-4': 2000,
        }}
        value={null}
        onChange={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    );

    const options = screen.getAllByTestId('create-agent-device-option');
    expect(options.map((el) => el.textContent)).toEqual([
      ...CHANNEL_ROWS,
      'StudionewChat.deviceSwitcher.onlineHint',
      'Mac mininewChat.deviceSwitcher.onlineHint',
      'Dash Macbook PronewChat.deviceSwitcher.offlineHint',
      'cindy-dash-us-desktop-99be44newChat.deviceSwitcher.offlineHint',
      'dashflownewChat.deviceSwitcher.offlineHint',
    ]);
    expect((options[0] as HTMLButtonElement).disabled).toBe(false);
    expect((options[1] as HTMLButtonElement).disabled).toBe(false);
    expect((options[2] as HTMLButtonElement).disabled).toBe(false);
    expect((options[3] as HTMLButtonElement).disabled).toBe(false);
    expect((options[4] as HTMLButtonElement).disabled).toBe(true);
    expect((options[5] as HTMLButtonElement).disabled).toBe(true);
    expect((options[6] as HTMLButtonElement).disabled).toBe(true);
  });

  it('places newly online device ahead of offline peers without explicit recency data', () => {
    render(
      <DeviceSwitcherPill
        devices={PEERS}
        value={null}
        onChange={vi.fn()}
        open
        onOpenChange={vi.fn()}
      />,
    );

    const options = screen.getAllByTestId('create-agent-device-option');
    expect(options.map((el) => el.textContent)).toEqual([
      ...CHANNEL_ROWS,
      'Mac mininewChat.deviceSwitcher.onlineHint',
      'StudionewChat.deviceSwitcher.onlineHint',
      'cindy-dash-us-desktop-99be44newChat.deviceSwitcher.offlineHint',
      'Dash Macbook PronewChat.deviceSwitcher.offlineHint',
      'dashflownewChat.deviceSwitcher.offlineHint',
    ]);
  });

  it('selects an online peer and closes the popover on click', () => {
    const onChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <DeviceSwitcherPill
        devices={PEERS}
        lastUsedAtByDeviceId={{ 'peer-4': 5000 }}
        value={null}
        onChange={onChange}
        open
        onOpenChange={onOpenChange}
      />,
    );

    const options = screen.getAllByTestId('create-agent-device-option');
    fireEvent.click(options[2]);
    expect(onChange).toHaveBeenCalledWith('peer-4', 'Mac mini');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
