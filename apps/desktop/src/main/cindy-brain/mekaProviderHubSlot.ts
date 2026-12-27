import type {
  MekaProviderHubCapabilitiesData,
  MekaProviderHubDevicesAndProvidersData,
  MekaProviderHubPluginAction,
  MekaProviderHubPluginResponse,
  MekaProviderHubStateData,
} from '../../shared/mekaProviderHub.js';

export interface MekaProviderHubAuthorization {
  id: 'meka-provider-hub';
  revision: string;
}

export interface MekaProviderHubSlotDeps {
  authorize(instance: string): Promise<MekaProviderHubAuthorization | null> | MekaProviderHubAuthorization | null;
  getCapabilities(): Promise<MekaProviderHubCapabilitiesData> | MekaProviderHubCapabilitiesData;
  listDevicesAndProviders(
    options?: { passive?: boolean },
  ): Promise<MekaProviderHubDevicesAndProvidersData>;
  getHubState(): Promise<MekaProviderHubStateData> | MekaProviderHubStateData;
  setHubEnabled(enabled: boolean): Promise<{ hubEnabled: boolean }>;
  setShareQuotaEnabled(enabled: boolean): Promise<{ shareQuotaEnabled: boolean }>;
  setProviderShare(input: {
    hostDeviceId: string;
    localProviderId: string;
    enabled: boolean;
  }): Promise<{ hostDeviceId: string; localProviderId: string; shareEnabled: boolean; sourceId: string | null }>;
  removeSource(sourceId: string): Promise<{ sourceId: string; deleted: true }>;
  syncNow(): Promise<MekaProviderHubDevicesAndProvidersData>;
  openPsbConsole(): Promise<{ opened: true; url: string }>;
  openDeviceLinkSettings(): Promise<{ opened: true }> | { opened: true };
  openOrgSignIn(): Promise<{ opened: true }> | { opened: true };
}

const VALID_ACTIONS = new Set<MekaProviderHubPluginAction>([
  'capabilities',
  'list_devices_and_providers',
  'get_hub_state',
  'set_hub_enabled',
  'set_share_quota_enabled',
  'set_provider_share',
  'remove_source',
  'sync_now',
  'open_psb_console',
  'open_device_link_settings',
  'open_org_signin',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requiredString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

function fail(code: string, message: string, hint?: string): MekaProviderHubPluginResponse<never> {
  return { ok: false, code, message, ...(hint ? { hint } : {}) };
}

export async function handleMekaProviderHubHostRequest(
  deps: MekaProviderHubSlotDeps,
  instance: string,
  raw: unknown,
): Promise<MekaProviderHubPluginResponse> {
  const auth = await deps.authorize(instance);
  if (!auth) {
    return fail('PERMISSION_DENIED', 'This plugin is not authorized for Meka Provider Hub host control');
  }
  if (!isRecord(raw) || raw.kind !== 'meka-provider-hub' || typeof raw.action !== 'string') {
    return fail('INVALID_REQUEST', 'Invalid Meka Provider Hub host request');
  }
  if (!VALID_ACTIONS.has(raw.action as MekaProviderHubPluginAction)) {
    return fail('UNKNOWN_ACTION', `Unsupported Meka Provider Hub action: ${raw.action}`);
  }
  const action = raw.action as MekaProviderHubPluginAction;
  const payload = isRecord(raw.payload) ? raw.payload : {};

  try {
    switch (action) {
      case 'capabilities':
        return { ok: true, data: await deps.getCapabilities() };
      case 'list_devices_and_providers': {
        const passive = payload.passive === true;
        return {
          ok: true,
          data: await deps.listDevicesAndProviders(passive ? { passive: true } : undefined),
        };
      }
      case 'get_hub_state':
        return { ok: true, data: await deps.getHubState() };
      case 'set_hub_enabled': {
        if (typeof payload.enabled !== 'boolean') {
          return fail('INVALID_PARAMS', 'enabled must be a boolean');
        }
        return { ok: true, data: await deps.setHubEnabled(payload.enabled) };
      }
      case 'set_share_quota_enabled': {
        if (typeof payload.enabled !== 'boolean') {
          return fail('INVALID_PARAMS', 'enabled must be a boolean');
        }
        return { ok: true, data: await deps.setShareQuotaEnabled(payload.enabled) };
      }
      case 'set_provider_share': {
        const hostDeviceId = requiredString(payload.hostDeviceId, 256);
        const localProviderId = requiredString(payload.localProviderId, 256);
        if (!hostDeviceId || !localProviderId || typeof payload.enabled !== 'boolean') {
          return fail('INVALID_PARAMS', 'hostDeviceId, localProviderId, and enabled are required');
        }
        return {
          ok: true,
          data: await deps.setProviderShare({
            hostDeviceId,
            localProviderId,
            enabled: payload.enabled,
          }),
        };
      }
      case 'remove_source': {
        const sourceId = requiredString(payload.sourceId, 160);
        if (!sourceId || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(sourceId)) {
          return fail('INVALID_PARAMS', 'sourceId is invalid');
        }
        return { ok: true, data: await deps.removeSource(sourceId) };
      }
      case 'sync_now':
        return { ok: true, data: await deps.syncNow() };
      case 'open_psb_console':
        return { ok: true, data: await deps.openPsbConsole() };
      case 'open_device_link_settings':
        return { ok: true, data: await deps.openDeviceLinkSettings() };
      case 'open_org_signin':
        return { ok: true, data: await deps.openOrgSignIn() };
    }
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'INTERNAL_ERROR';
    const message = error instanceof Error ? error.message : 'Meka Provider Hub request failed';
    return fail(code, message);
  }
}
