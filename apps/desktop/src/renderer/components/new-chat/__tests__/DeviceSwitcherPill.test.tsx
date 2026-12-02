// @vitest-environment jsdom

/**
 * 测试价值
 * - 生产入口与可观察结果：真实渲染 `DeviceSwitcherPill`（创建页位置渠道菜单），断言「远程工作区」
 *   作为与「本机 / MCPR远程 / 设备…」并列的渠道出现、可被选中，且选中态反映在 pill 文案上；
 *   同时锁住上游的设备排序（在线优先 + 最近使用倒序）。
 * - Bug／规则依据：产品口径 2026-11-25（远程工作区是位置渠道，不再自绘目标头）。
 * - 现有覆盖缺口：草稿页路由不可挂载；设备 pill 的渠道行是用户进入远程工作区（并看到工作区
 *   下拉）的唯一入口，缺这一行整个功能在界面上不可达。
 * - 最小失败输入：若渠道行没接上 `onPsbRemoteSelect`，点它只会关闭菜单而不切换渠道，
 *   项目胶囊仍列本机项目 —— 用户无法进入远程工作区。
 * - tier：unit（jsdom + 受控 Popover，无网络/进程）。
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { DeviceSwitcherPill } from '../DeviceSwitcherPill';
import type { SelectableDevice } from '@/hooks/useControllableDevices';

afterEach(() => {
  cleanup();
});

// Meka 在位置菜单里新增了两条并列渠道行（MCPR 远程 / 远程工作区），所以所有设备行都排在
// 这两行之后；预期文本按 DeviceRow 的 textContent（name + hint）拼接。
const CHANNEL_ROWS = [
  'ccAgent.sidebar.machineSwitcher.localMachinenewChat.deviceSwitcher.localHint',
  'newChat.deviceSwitcher.mcprRemoteLabelnewChat.deviceSwitcher.mcprRemoteDisconnectedHint',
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
  it('lists 远程工作区 next to local / MCPR channels and reports selection', () => {
    const { onPsbRemoteSelect, onOpenChange } = renderPill();

    const rows = screen.getAllByTestId('create-agent-device-option');
    // 本机 + MCPR远程 + 远程工作区（设备列表为空）。
    expect(rows).toHaveLength(3);
    const channelRow = rows.find(
      (row) => row.textContent?.includes('remoteWorkspace.sidebar.title'),
    );
    expect(channelRow).toBeTruthy();
    fireEvent.click(channelRow!);
    expect(onPsbRemoteSelect).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows the channel as the current location when selected', () => {
    renderPill({ psbSelected: true });
    // pill 文案从「本机」切换成渠道名（aria-label 同时带上当前值）。
    expect(screen.getByTestId('create-agent-device-pill').getAttribute('aria-label')).toContain(
      'remoteWorkspace.sidebar.title',
    );
  });

  it('exposes the position channels as a single-choice radiogroup with a checked option', () => {
    // 位置是互斥单选：读屏需要「一组里当前选的是哪一项」，而不是一串独立按钮。
    // 最小失败输入：行上没有 role/aria-checked 时，用户（读屏）无法知道当前跑在哪台设备上。
    renderPill({
      devices: [{ deviceId: 'device-a', name: 'Device A', platform: null, online: true }],
      value: 'device-a',
    });
    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-label')).toBe('newChat.deviceSwitcher.label');
    const options = screen.getAllByRole('radio');
    expect(options).toHaveLength(4);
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
  { deviceId: 'dev-1', name: 'cindy-dash-us-desktop-99be44', platform: 'linux', online: false },
  { deviceId: 'dev-2', name: 'dashflow', platform: 'darwin', online: false },
  { deviceId: 'dev-3', name: 'Dash Macbook Pro', platform: 'darwin', online: false },
  { deviceId: 'dev-4', name: 'Mac mini', platform: 'darwin', online: true },
  { deviceId: 'dev-5', name: 'Studio', platform: 'darwin', online: true },
];

describe('DeviceSwitcherPill', () => {
  it('renders local machine first, then online peers by recency/name, then offline peers disabled', () => {
    render(
      <DeviceSwitcherPill
        devices={PEERS}
        lastUsedAtByDeviceId={{
          'dev-3': 9000, // offline but recently used → top of offline group, never above online
          'dev-5': 5000, // online & most recently used → first peer
          'dev-4': 2000, // online & older → second peer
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
    // 三个渠道行 + 两台在线设备可点；三台离线设备禁用。
    expect((options[0] as HTMLButtonElement).disabled).toBe(false);
    expect((options[1] as HTMLButtonElement).disabled).toBe(false);
    expect((options[2] as HTMLButtonElement).disabled).toBe(false);
    expect((options[3] as HTMLButtonElement).disabled).toBe(false);
    expect((options[4] as HTMLButtonElement).disabled).toBe(false);
    expect((options[5] as HTMLButtonElement).disabled).toBe(true);
    expect((options[6] as HTMLButtonElement).disabled).toBe(true);
    expect((options[7] as HTMLButtonElement).disabled).toBe(true);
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
        lastUsedAtByDeviceId={{ 'dev-4': 5000 }}
        value={null}
        onChange={onChange}
        open
        onOpenChange={onOpenChange}
      />,
    );

    const options = screen.getAllByTestId('create-agent-device-option');
    fireEvent.click(options[3]);
    expect(onChange).toHaveBeenCalledWith('dev-4', 'Mac mini');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
