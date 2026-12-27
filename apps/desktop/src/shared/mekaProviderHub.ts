export type MekaHubAccessStatus = 'open' | 'paused' | 'closed';

export type MekaHubDefaultAccess = 'whitelist' | 'all';

export type MekaHubAgent = 'claude-code' | 'codex' | 'pi' | 'acp';

export type MekaHubProviderKind = 'subscription' | 'api' | 'local' | 'group' | 'managed' | 'plugin';

export type MekaHubMembershipState =
  | 'unpaired'
  | 'need_invite'
  | 'invite_issued'
  | 'guest_joined'
  | 'synced'
  | 'paused'
  | 'removing'
  | 'removed'
  | 'manual_conflict'
  | 'self_account';

export type MekaHubBindMode = 'share' | 'own_device' | 'local_self';

export interface MekaHubModelAgentInfo {
  wireModelId: string;
  contextWindow?: number;
  maxOutput?: number;
  efforts?: string[];
  defaultEffort?: string | null;
}

export interface MekaProviderHubSub2ApiPolicyModel {
  modelId: string;
  modelKey: string;
  displayName: string;
  effectiveStatus: MekaHubAccessStatus;
  reason?: string | null;
}

export interface MekaProviderHubSharedModel {
  modelId: string;
  modelKey: string;
  displayName: string;
  agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>>;
  effectiveStatus: MekaHubAccessStatus;
}

export interface MekaProviderHubSharedSource {
  sourceId: string;
  ownerPersonId: number;
  ownerName: string;
  hostDeviceId: string;
  hostDeviceName: string;
  localProviderId: string;
  providerName: string;
  providerKind: MekaHubProviderKind;
  cindyShareId: string | null;
  deviceKey: string | null;
  bindMode: MekaHubBindMode;
  membershipState: MekaHubMembershipState;
  hostOnline: boolean;
  sourceStatus: MekaHubAccessStatus;
  lastError?: string | null;
  models: MekaProviderHubSharedModel[];
}

export interface MekaProviderHubAssignedGroup {
  groupId: string;
  name: string;
  status: 'open' | 'paused';
}

export interface MekaProviderHubCatalogSnapshot {
  status: 'idle' | 'ready' | 'error';
  fetchedAt: number | null;
  error: string | null;
  assignedGroup: MekaProviderHubAssignedGroup | null;
  sub2apiPolicy: {
    models: MekaProviderHubSub2ApiPolicyModel[];
  };
  sharedSources: MekaProviderHubSharedSource[];
  managedShareIds: string[];
}

export const MEKA_PROVIDER_HUB_IPC = {
  GET_CATALOG: 'meka-provider-hub:get-catalog',
  REFRESH_CATALOG: 'meka-provider-hub:refresh-catalog',
  CATALOG_CHANGED: 'meka-provider-hub:catalog-changed',
} as const;

export interface MekaProviderHubBridge {
  getCatalog(): Promise<MekaProviderHubCatalogSnapshot>;
  refreshCatalog(): Promise<MekaProviderHubCatalogSnapshot>;
  onCatalogChanged(callback: (snapshot: MekaProviderHubCatalogSnapshot) => void): () => void;
}

export function mekaProviderHubDeviceKey(
  bindMode: MekaHubBindMode,
  cindyShareId: string | null,
  hostDeviceId: string,
): string | null {
  if (bindMode === 'share' && cindyShareId) return `share:${cindyShareId}`;
  if (bindMode === 'own_device') return hostDeviceId;
  return null;
}

export function createEmptyMekaProviderHubCatalogSnapshot(): MekaProviderHubCatalogSnapshot {
  return {
    status: 'idle',
    fetchedAt: null,
    error: null,
    assignedGroup: null,
    sub2apiPolicy: { models: [] },
    sharedSources: [],
    managedShareIds: [],
  };
}

export type MekaProviderHubPluginAction =
  | 'capabilities'
  | 'list_devices_and_providers'
  | 'get_hub_state'
  | 'set_hub_enabled'
  | 'set_provider_share'
  | 'remove_source'
  | 'sync_now'
  | 'open_psb_console'
  | 'open_device_link_settings'
  | 'open_org_signin';

export interface MekaProviderHubDeviceLinkIssue {
  code: string;
  message: string;
  fixAction?: 'open_device_link_settings' | 'open_org_signin';
}

export interface MekaProviderHubCapabilitiesData {
  hostSupported: true;
  version: 1;
  supportsRemoteDevices: true;
  psbConsoleUrl: string | null;
  orgSignedIn: boolean;
  deviceLinkReady: boolean;
  deviceLinkIssues: MekaProviderHubDeviceLinkIssue[];
}

export interface MekaProviderHubPluginProviderModel {
  modelKey: string;
  displayName: string;
  agents: MekaHubAgent[];
}

export interface MekaProviderHubPluginProviderItem {
  localProviderId: string;
  providerName: string;
  providerKind: MekaHubProviderKind;
  shareable: boolean;
  unshareableReason?: string | null;
  warning?: string | null;
  shareEnabled: boolean;
  sourceId?: string | null;
  adminStatus?: MekaHubAccessStatus | null;
  cindyShareId?: string | null;
  modelCount: number;
  syncedMemberCount: number;
  memberCount: number;
  models: MekaProviderHubPluginProviderModel[];
}

export interface MekaProviderHubPluginDeviceItem {
  deviceId: string;
  deviceName: string;
  isLocal: boolean;
  isRemoteUpstream: boolean;
  online: boolean;
  remoteControlReady: boolean;
  remoteControlReason?: string | null;
  providers: MekaProviderHubPluginProviderItem[];
}

export interface MekaProviderHubDevicesAndProvidersData {
  hubEnabled: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  devices: MekaProviderHubPluginDeviceItem[];
}

export interface MekaProviderHubStateData {
  hubEnabled: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  activeSourceCount: number;
  pendingInviteCount: number;
  psbConsoleUrl: string | null;
}

export type MekaProviderHubPluginResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; hint?: string };
