// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { Tooltip } from '@/components/ui/tooltip';
import { WorktreeProvider } from '@/contexts/WorktreeContext';
import { PrRefsProvider } from '@/contexts/PrRefsContext';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  renameDeviceLinkDevice,
  retryDeviceLinkDeviceList,
} from '@/features/device-link/useDeviceLinkDeviceList';
import i18n from '@/i18n';
import { setCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import {
  applyAgentDeviceModelChoice,
  applyRemoteDraftPluginEnginePreference,
  getDraft,
  patchDraft,
  setNewMakerDraftOwner,
} from '@/state/newMakerDraft';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../../shared/mekaProviderHub';
import { FeatureSidebarSlotProvider } from '../../feature-context';
import { NewMakerDraftRoute } from '../NewMakerDraftRoute';

const owner = 'draft-owner';
const hubState = vi.hoisted(() => ({
  catalog: null as MekaProviderHubCatalogSnapshot | null,
}));
vi.mock('@/contexts/AuthContext', async original => ({
  ...await original<typeof import('@/contexts/AuthContext')>(),
  useAuth: () => ({
    dataOwnerId: getDataOwnerGeneration().dataOwnerId ?? owner,
    dataOwnerGeneration: getDataOwnerGeneration().generation,
  }),
}));
vi.mock('@/hooks/useMekaProviderHubCatalog', async original => ({
  ...await original<typeof import('@/hooks/useMekaProviderHubCatalog')>(),
  useMekaProviderHubCatalog: () => ({
    catalog: hubState.catalog ?? createEmptyMekaProviderHubCatalogSnapshot(),
    refresh: vi.fn(),
  }),
}));
vi.mock('@/components/new-chat/ChatInput', () => ({ ChatInput: () => null }));

afterEach(() => {
  cleanup();
  hubState.catalog = null;
  setCurrentAuthDeviceId(null);
  setNewMakerDraftOwner(null);
  setDataOwnerGeneration(null);
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

it('refreshes the selected model source on the new task page without changing the draft choice', async () => {
  const agent = { deviceId: 'agent', name: 'Studio', platform: 'win32', appVersion: '1',
    online: true, busy: false, remoteControlEnabled: true, controlEnabled: true, isSelf: false, lastSeenAt: null };
  const host = { ...agent, deviceId: 'host', name: 'Office' };
  const self = { ...agent, deviceId: 'controller', name: 'My PC', selfName: 'System', isSelf: true };
  const directory = Promise.withResolvers<{ devices: DeviceLinkDeviceView[] }>();
  const subscribe = () => () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('electronAPI', {
    platform: 'win32',
    deviceLink: {
      getState: async () => ({ linkStatus: 'online' }), listDevices: () => directory.promise,
      onPresenceChanged: subscribe, onStatusChanged: subscribe, onRemotePush: subscribe,
      invoke: async (_id: string, channel: string) => {
        if (channel === 'maker:plugins:get-state') return { effectiveEnabled: true, collabWorkspaceKind: 'dialogue' };
        if (channel === 'maker:model-catalog:read') return {
          locations: [agent, self].map(device => ({ agentDeviceId: device.deviceId, name: device.name })),
        };
        return null;
      },
      subscribe, unsubscribe: subscribe,
    },
    maker: {
      listAvailableAgents: async () => ['codex'], getCapabilities: async () => null,
      plugins: { getState: async () => ({ effectiveEnabled: true }) },
      crossAgent: { onStep: subscribe, detect: async () => ({ items: [] }) },
      onDesktopCommandTriggered: subscribe, onPiPackagesChanged: subscribe,
    },
    ghosts: {
      listSync: () => ({ ghosts: [] }),
      listPickerModels: async () => [],
      uiPrompts: async () => [],
      onChanged: subscribe,
    },
    localDb: {
      mekaProjects: { list: async () => [] },
      projectAliases: { list: async () => [], onChanged: subscribe },
      recentWorkdirs: { list: async () => [], onChanged: subscribe },
    },
    onNewMakerWorktreeBranchChanged: subscribe,
    getNewMakerWorktreeBranchPreference: async () => null,
    worktreeListAll: async () => [],
    gitContext: { listAllPrRefs: async () => [], onPrRefsChanged: subscribe },
    remoteSsh: { list: async () => ({ hosts: [] }), onStatusChanged: subscribe },
    modelGroups: { get: async () => ({ routes: [] }) },
  });
  setDataOwnerGeneration(owner);
  setCurrentAuthDeviceId(self.deviceId);
  setNewMakerDraftOwner(owner);
  await i18n.changeLanguage('zh-CN');
  expect(applyAgentDeviceModelChoice({
    agentDeviceId: agent.deviceId, agentDeviceName: 'Before', agent: 'codex',
    model: 'gpt-5.5', providerId: 'fixture-provider', effort: 'medium', fastMode: false,
  })).toBe(true);
  const choice = { ...getDraft().remoteModelChoice };
  setNewMakerDraftOwner(null);
  setNewMakerDraftOwner(owner);
  const router = createMemoryRouter([{ path: '/cc-agent/new', element: <NewMakerDraftRoute /> }], {
    initialEntries: ['/cc-agent/new'],
  });
  render(<ConfirmDialogProvider><WorktreeProvider><PrRefsProvider><Tooltip.Provider>
    <FeatureSidebarSlotProvider isCollapsed={false}><RouterProvider router={router} /></FeatureSidebarSlotProvider>
  </Tooltip.Provider></PrRefsProvider></WorktreeProvider></ConfirmDialogProvider>);
  const banner = (device: string) => i18n.t('ccAgent.draft.agentDeviceBanner', { device });
  expect(await screen.findByText(banner('Before'))).toBeTruthy();
  await act(async () => directory.resolve({ devices: [host, agent, self] }));
  expect(screen.getByText(banner('Studio'))).toBeTruthy();
  act(() => renameDeviceLinkDevice(agent.deviceId, 'Studio new'));
  expect(screen.getByText(banner('Studio new'))).toBeTruthy();
  expect(getDraft().remoteModelChoice).toEqual(choice);
  act(() => patchDraft({ deviceLinkDeviceId: host.deviceId, deviceLinkDeviceName: host.name,
    agentDeviceId: agent.deviceId, agentDeviceName: 'Before' }));
  expect(await screen.findByText(i18n.t('ccAgent.draft.agentDeviceElsewhereBanner', { device: 'Studio new' }))).toBeTruthy();
  expect(getDraft()).toMatchObject({ deviceLinkDeviceId: host.deviceId, agentDeviceId: agent.deviceId });
  act(() => patchDraft({ agentDeviceId: self.deviceId, agentDeviceName: 'Before' }));
  expect(await screen.findByText(i18n.t('ccAgent.draft.agentDeviceElsewhereBanner', { device: 'My PC' }))).toBeTruthy();
  act(() => renameDeviceLinkDevice(self.deviceId, 'Design PC'));
  expect(screen.getByText(i18n.t('ccAgent.draft.agentDeviceElsewhereBanner', { device: 'Design PC' }))).toBeTruthy();
  expect(screen.getByText(i18n.t('ccAgent.draft.remoteDialogueBanner', { device: host.name }))).toBeTruthy();
  expect(getDraft()).toMatchObject({ deviceLinkDeviceId: host.deviceId, agentDeviceId: self.deviceId });
});

function setupBannerEnvironment(devices: DeviceLinkDeviceView[]) {
  const subscribe = () => () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('electronAPI', {
    platform: 'win32',
    deviceLink: {
      getState: async () => ({ linkStatus: 'online' }),
      listDevices: async () => ({ devices }),
      onPresenceChanged: subscribe,
      onStatusChanged: subscribe,
      onRemotePush: subscribe,
      invoke: async (_id: string, channel: string) => {
        if (channel === 'maker:plugins:get-state') return { effectiveEnabled: true, collabWorkspaceKind: 'dialogue' };
        if (channel === 'maker:model-catalog:read') {
          return { locations: devices.map((device) => ({ agentDeviceId: device.deviceId, name: device.name })) };
        }
        return null;
      },
      subscribe,
      unsubscribe: subscribe,
    },
    maker: {
      listAvailableAgents: async () => ['codex', 'pi', 'claude-code'],
      getCapabilities: async () => null,
      plugins: { getState: async () => ({ effectiveEnabled: true }) },
      crossAgent: { onStep: subscribe, detect: async () => ({ items: [] }) },
      onDesktopCommandTriggered: subscribe,
      onPiPackagesChanged: subscribe,
    },
    ghosts: {
      listSync: () => ({ ghosts: [] }),
      listPickerModels: async () => [],
      uiPrompts: async () => [],
      onChanged: subscribe,
    },
    localDb: {
      mekaProjects: { list: async () => [] },
      projectAliases: { list: async () => [], onChanged: subscribe },
      recentWorkdirs: { list: async () => [], onChanged: subscribe },
    },
    onNewMakerWorktreeBranchChanged: subscribe,
    getNewMakerWorktreeBranchPreference: async () => null,
    worktreeListAll: async () => [],
    gitContext: { listAllPrRefs: async () => [], onPrRefsChanged: subscribe },
    remoteSsh: { list: async () => ({ hosts: [] }), onStatusChanged: subscribe },
    modelGroups: { get: async () => ({ routes: [] }) },
  });
}

function renderDraftRoute() {
  const router = createMemoryRouter([{ path: '/cc-agent/new', element: <NewMakerDraftRoute /> }], {
    initialEntries: ['/cc-agent/new'],
  });
  return render(
    <ConfirmDialogProvider>
      <WorktreeProvider>
        <PrRefsProvider>
          <Tooltip.Provider>
            <FeatureSidebarSlotProvider isCollapsed={false}>
              <RouterProvider router={router} />
            </FeatureSidebarSlotProvider>
          </Tooltip.Provider>
        </PrRefsProvider>
      </WorktreeProvider>
    </ConfirmDialogProvider>,
  );
}

it('shows agentDeviceBanner on local workspace and agentDeviceElsewhereBanner on MCPR/PSB for both native remote GPT and Gemini', async () => {
  const testOwner = 'draft-owner-remote-banner';
  const studio = {
    deviceId: 'agent', name: 'Studio', platform: 'win32', appVersion: '1',
    online: true, busy: false, remoteControlEnabled: true, controlEnabled: true, isSelf: false, lastSeenAt: null,
  };
  const self = { ...studio, deviceId: 'controller', name: 'My PC', selfName: 'System', isSelf: true };
  setupBannerEnvironment([studio, self]);
  setDataOwnerGeneration(testOwner);
  setCurrentAuthDeviceId(self.deviceId);
  setNewMakerDraftOwner(testOwner);
  await i18n.changeLanguage('zh-CN');

  const localBanner = i18n.t('ccAgent.draft.agentDeviceBanner', { device: 'Studio' });
  const elsewhereBanner = i18n.t('ccAgent.draft.agentDeviceElsewhereBanner', { device: 'Studio' });

  expect(applyAgentDeviceModelChoice({
    agentDeviceId: studio.deviceId, agentDeviceName: 'Studio', agent: 'codex',
    model: 'gpt-6.2-sol', providerId: 'openai-subscription', effort: 'high', fastMode: false,
  })).toBe(true);
  retryDeviceLinkDeviceList();
  await act(async () => {
    renderDraftRoute();
  });
  expect(await screen.findByText(localBanner)).toBeTruthy();

  await act(async () => {
    expect(applyRemoteDraftPluginEnginePreference({
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      modelId: 'gemini-3-pro',
      deviceId: studio.deviceId,
    })).toBe(true);
  });
  expect(await screen.findByText(localBanner)).toBeTruthy();

  await act(async () => {
    patchDraft({ workingDir: '/remote/repo', remoteHostId: 'mcpr:inst-1' });
  });
  expect(await screen.findByText(elsewhereBanner)).toBeTruthy();
  expect(screen.queryByText(localBanner)).toBeNull();

  await act(async () => {
    expect(applyAgentDeviceModelChoice({
      agentDeviceId: studio.deviceId, agentDeviceName: 'Studio', agent: 'pi',
      model: 'gpt-6.2-sol', providerId: 'openai-subscription', effort: 'high', fastMode: false,
    })).toBe(true);
  });
  expect(await screen.findByText(elsewhereBanner)).toBeTruthy();
  expect(screen.queryByText(localBanner)).toBeNull();

  await act(async () => {
    patchDraft({
      psbTarget: {
        workspaceId: 'ws-9',
        workspaceTitle: 'PSB Workspace',
        directoryName: 'ws-9',
        clientId: 'c-9',
        clientName: 'Runner',
        sessionId: 'sess-9',
      },
    });
  });
  expect(await screen.findByText(elsewhereBanner)).toBeTruthy();
  expect(screen.queryByText(localBanner)).toBeNull();
});

it('hides the bottom banner consistently for Cindy Meka managed GPT and Gemini across own_device and share sources', async () => {
  const testOwner = 'draft-owner-meka-hub-banner';
  const oregon = {
    deviceId: 'agent', name: 'Oregon', platform: 'linux', appVersion: '1',
    online: true, busy: false, remoteControlEnabled: true, controlEnabled: true, isSelf: false, lastSeenAt: null,
  };
  const self = { ...oregon, deviceId: 'controller', name: 'My PC', selfName: 'System', isSelf: true };
  setupBannerEnvironment([oregon, self]);
  hubState.catalog = {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    sharedSources: [
      {
        sourceId: 'src-own-openai',
        ownerPersonId: 1,
        ownerName: 'Me',
        hostDeviceId: oregon.deviceId,
        hostDeviceName: oregon.name,
        localProviderId: 'openai-subscription',
        providerName: 'OpenAI',
        providerKind: 'subscription',
        cindyShareId: null,
        deviceKey: oregon.deviceId,
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gpt-6.2-sol',
            modelKey: 'gpt-6.2-sol',
            displayName: 'GPT-6.2-Sol',
            effectiveStatus: 'open',
            agents: { codex: { wireModelId: 'gpt-6.2-sol' }, pi: { wireModelId: 'gpt-6.2-sol' } },
          },
        ],
      },
      {
        sourceId: 'src-own-agy',
        ownerPersonId: 1,
        ownerName: 'Me',
        hostDeviceId: oregon.deviceId,
        hostDeviceName: oregon.name,
        localProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
        cindyShareId: null,
        deviceKey: oregon.deviceId,
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gemini-3-pro',
            modelKey: 'gemini-3-pro',
            displayName: 'Gemini Neon',
            effectiveStatus: 'open',
            agents: { acp: { wireModelId: 'gemini-3-pro' } },
          },
        ],
      },
      {
        sourceId: 'src-share-openai',
        ownerPersonId: 2,
        ownerName: 'Alice',
        hostDeviceId: 'dev-alice',
        hostDeviceName: 'Alice PC',
        localProviderId: 'openai-subscription',
        providerName: 'OpenAI',
        providerKind: 'subscription',
        cindyShareId: 'sh-1',
        deviceKey: 'share:sh-1',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gpt-6.2-sol',
            modelKey: 'gpt-6.2-sol',
            displayName: 'GPT-6.2-Sol',
            effectiveStatus: 'open',
            agents: { pi: { wireModelId: 'gpt-6.2-sol' } },
          },
        ],
      },
      {
        sourceId: 'src-share-agy',
        ownerPersonId: 2,
        ownerName: 'Alice',
        hostDeviceId: 'dev-alice',
        hostDeviceName: 'Alice PC',
        localProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
        cindyShareId: 'sh-2',
        deviceKey: 'share:sh-2',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gemini-3-pro',
            modelKey: 'gemini-3-pro',
            displayName: 'Gemini Neon',
            effectiveStatus: 'open',
            agents: { acp: { wireModelId: 'gemini-3-pro' } },
          },
        ],
      },
    ],
    managedShareIds: ['sh-1', 'sh-2'],
  };
  setDataOwnerGeneration(testOwner);
  setCurrentAuthDeviceId(self.deviceId);
  setNewMakerDraftOwner(testOwner);
  await i18n.changeLanguage('zh-CN');

  const assertNoRemoteBanner = (device: string) => {
    expect(screen.queryByText(i18n.t('ccAgent.draft.agentDeviceBanner', { device }))).toBeNull();
    expect(screen.queryByText(i18n.t('ccAgent.draft.agentDeviceElsewhereBanner', { device }))).toBeNull();
  };

  expect(applyAgentDeviceModelChoice({
    agentDeviceId: oregon.deviceId, agentDeviceName: oregon.name, agent: 'codex',
    model: 'gpt-6.2-sol', providerId: 'openai-subscription', effort: 'high', fastMode: false,
  })).toBe(true);
  retryDeviceLinkDeviceList();
  await act(async () => {
    renderDraftRoute();
  });
  expect(getDraft().agentDeviceId).toBe(oregon.deviceId);
  assertNoRemoteBanner('Oregon');

  await act(async () => {
    expect(applyRemoteDraftPluginEnginePreference({
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      modelId: 'gemini-3-pro',
      deviceId: oregon.deviceId,
    })).toBe(true);
  });
  expect(getDraft().pluginEngine?.deviceId).toBe(oregon.deviceId);
  assertNoRemoteBanner('Oregon');

  await act(async () => {
    expect(applyAgentDeviceModelChoice({
      agentDeviceId: 'share:sh-1', agentDeviceName: 'Alice', agent: 'pi',
      model: 'gpt-6.2-sol', providerId: 'openai-subscription', effort: 'high', fastMode: false,
    })).toBe(true);
  });
  expect(getDraft().agentDeviceId).toBe('share:sh-1');
  assertNoRemoteBanner('Alice');

  await act(async () => {
    expect(applyRemoteDraftPluginEnginePreference({
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      modelId: 'gemini-3-pro',
      deviceId: 'share:sh-2',
    })).toBe(true);
  });
  expect(getDraft().pluginEngine?.deviceId).toBe('share:sh-2');
  assertNoRemoteBanner('Alice');
});
