// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const placement = vi.hoisted(() => ({
  tabCreated: true,
  throwOnOpen: false,
  tabs: new Map<string, { id: string }>(),
}));

vi.mock('@/features/right-sidebar/globalTabs', () => ({
  findGlobalTabByInstance: (instanceId: string) => placement.tabs.get(instanceId) ?? null,
}));

const openPluginInSidebar = vi.hoisted(() =>
  vi.fn(async (_ghost: unknown, _view?: string): Promise<void> => undefined),
);
vi.mock('@/features/right-sidebar/pluginPlacement', () => ({
  openPluginInSidebar: (ghost: unknown, view?: string) => openPluginInSidebar(ghost, view),
}));

import type { InstalledGhost } from '../../../../shared/ghost';
import { installedGhostStoragePart } from '../../../../shared/pluginIdentity';
import { useGhostPanelLauncher, type GhostPanelLauncher, type GhostPanelOpenResult } from '../useGhostPanelLauncher';

const ghost = (id: string, position: 'left' | 'tab' = 'left'): InstalledGhost => ({
  enabled: true,
  dir: `/plugins/${id}`,
  approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
  manifest: {
    schemaVersion: 2,
    id,
    name: id,
    version: '1.0.0',
    kind: 'chip',
    entry: 'main.js',
    slots: ['panel'],
    panel: {
      title: id,
      html: 'panel.html',
      position,
    },
  },
});

const rootInstance = (id: string): InstalledGhost => ({
  ...ghost(id),
  dir: `/brain/_ns/_root/${id}`,
  instanceKey: `_root__${id}`,
  namespace: null,
  namespaceState: 'confirmed',
});

let launcher: GhostPanelLauncher;
let openPageHostMock: ReturnType<typeof vi.fn>;

function Harness({ ghosts }: { ghosts: InstalledGhost[] }) {
  launcher = useGhostPanelLauncher({
    ghosts,
    openPageHost: openPageHostMock,
  });
  return null;
}

beforeEach(() => {
  placement.tabCreated = true;
  placement.throwOnOpen = false;
  placement.tabs.clear();
  openPageHostMock = vi.fn();
  openPluginInSidebar.mockReset().mockImplementation(async (ghost: unknown) => {
    if (placement.throwOnOpen) throw new Error('sidebar layout tree unavailable');
    if (placement.tabCreated) {
      placement.tabs.set(installedGhostStoragePart(ghost as InstalledGhost), { id: 'global-tab' });
    }
  });
});

afterEach(() => {
  cleanup();
});

describe('useGhostPanelLauncher', () => {
  it('opens the upstream right-sidebar tab for a docked panel', async () => {
    render(<Harness ghosts={[ghost('meka-p4')]} />);

    let result: GhostPanelOpenResult | undefined;
    await act(async () => {
      result = await launcher.openPanel('meka-p4');
    });

    expect(result).toBe('docked');
    expect(openPluginInSidebar).toHaveBeenCalledTimes(1);
    expect(openPluginInSidebar.mock.calls[0]?.[1]).toBe('panel');
  });

  it('reports unavailable when the docked tab could not be created', async () => {
    placement.tabCreated = false;
    render(<Harness ghosts={[ghost('meka-p4')]} />);

    let result: GhostPanelOpenResult | undefined;
    await act(async () => {
      result = await launcher.openPanel('meka-p4');
    });

    expect(openPluginInSidebar).toHaveBeenCalledTimes(1);
    expect(result).toBe('unavailable');
  });

  it('reports unavailable when the sidebar opener throws instead of swallowing it', async () => {
    placement.throwOnOpen = true;
    render(<Harness ghosts={[ghost('meka-p4')]} />);

    let result: GhostPanelOpenResult | undefined;
    await act(async () => {
      result = await launcher.openPanel('meka-p4');
    });

    expect(result).toBe('unavailable');
  });

  it('resolves the physical instance key of a new-layout root install', async () => {
    render(<Harness ghosts={[rootInstance('meka-p4')]} />);

    let result: GhostPanelOpenResult | undefined;
    await act(async () => {
      result = await launcher.openPanel('_root__meka-p4');
    });

    expect(result).toBe('docked');
    expect(openPluginInSidebar).toHaveBeenCalledTimes(1);
  });

  it('hands tab-form panels to the page host instead of opening a sidebar tab', async () => {
    render(<Harness ghosts={[ghost('tab-plugin', 'tab')]} />);

    let result: GhostPanelOpenResult | undefined;
    await act(async () => {
      result = await launcher.openPanel('tab-plugin');
    });

    expect(result).toBe('page');
    expect(openPageHostMock).toHaveBeenCalledWith('tab-plugin');
    expect(openPluginInSidebar).not.toHaveBeenCalled();
  });
});
