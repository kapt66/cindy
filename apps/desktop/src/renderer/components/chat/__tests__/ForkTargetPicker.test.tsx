// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ModelRouteSelectorContent } from '@/components/new-chat/ModelRouteSelector';
import { setCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import { ForkTargetPicker } from '../ForkTargetPicker';

const state = vi.hoisted(() => ({ agents: vi.fn(), picker: vi.fn(), selector: vi.fn() }));

vi.mock('@/hooks/useAvailableAgents', () => ({ useModelPickerAgents: state.agents }));
vi.mock('@/components/new-chat/modelPickerPreferences', () => ({ useTransientModelPickerPreferences: () => ({}) }));
vi.mock('@/hooks/usePluginModelPickerEngines', () => ({ usePluginModelPickerEngines: state.picker }));
vi.mock('@/components/new-chat/ModelRouteSelector', () => ({
  ModelRouteSelectorContent: (props: ComponentProps<typeof ModelRouteSelectorContent>) => {
    state.selector(props);
    return <button onClick={() => props.pluginEngines?.onSelect({
      providerId: 'acp-plugin:antigravity:agy', modelId: 'gemini', deviceId: 'controller',
    })}>Antigravity</button>;
  },
}));

afterEach(() => {
  cleanup();
  setCurrentAuthDeviceId(null);
  vi.clearAllMocks();
});

it('keeps a remote ACP fork selection out of the built-in model catalogue and agent fields', () => {
  setCurrentAuthDeviceId('controller');
  state.picker.mockImplementation(({ onSelect }) => ({ engines: [], active: null, onSelect }));
  const onChange = vi.fn();
  render(<ForkTargetPicker deviceId="host" onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Antigravity' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini', effort: '', fastMode: false, agentDeviceId: 'controller',
  });
  expect(state.agents).toHaveBeenLastCalledWith('codex', 'host');
  expect(state.selector).toHaveBeenLastCalledWith(expect.objectContaining({
    deviceId: 'host', agentDeviceId: null, modelId: '', currentProviderId: null, vendorKey: undefined,
  }));
  expect(state.picker).toHaveBeenLastCalledWith(expect.objectContaining({
    hostDeviceId: 'host', active: expect.objectContaining({ agentDeviceId: 'controller', agentKind: 'acp' }),
  }));
});
