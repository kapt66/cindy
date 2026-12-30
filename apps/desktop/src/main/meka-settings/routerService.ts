import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  buildMcprRemoteHostId,
  isMekaRouterInstanceAvailable,
  ROUTER_INSTANCE_NAME_PATTERN,
  type MekaRouterInstance,
  type MekaRouterRoute,
  type MekaRouterSettingsView,
  type MekaRouterTemplate,
  type MekaRouterTool,
} from '../../shared/meka-router.js';
import {
  compareMekaPluginVersion,
  type MekaDevPluginUploadInfo,
  type MekaDevPluginUploadResult,
  type MekaPluginVisibility,
} from '../../shared/mekaDevPlugin.js';
import {
  nextMekaSkillVersion,
  type MekaSkillManagementInfo,
  type MekaSkillPublishInfo,
  type MekaSkillPublishResult,
  type MekaSkillSourcePreview,
  type MekaSkillVisibility,
} from '../../shared/mekaSkillMarket.js';
import {
  createMekaRouterClient,
  MekaRouterRequestError,
  type FetchLike,
  type ManagedMekaPlugin,
  type MekaRouterClient,
  type MekaRouterSessionRefreshResult,
} from './routerClient.js';
import {
  MekaRouterNotConfiguredError,
  MekaRouterUnavailableError,
  toMekaRouterFailureError,
} from './mekaRouterFailure.js';
import { classifyMekaRouterToolRisk, type MekaToolRisk } from './mekaRiskPolicy.js';
import { DEFAULT_MEKA_MCPROUTER_URL } from './config.js';
import {
  MCPR_CAPABILITY_CONTRACT_VERSION,
  type McprCallRequest,
  type McprCallResponse,
  type McprStatus,
} from '../../shared/mcpr-plugin-capability.js';

type JsonRecord = Record<string, unknown>;

function publishError(code: string, message: string): Error {
  const error = new Error(message);
  (error as Error & { code: string }).code = code;
  return error;
}

function toMekaPluginPublishError(error: unknown, version: string): Error | null {
  if (!(error instanceof MekaRouterRequestError) || error.status !== 409) return null;
  const errorText = error.errorText?.trim() || null;
  if (errorText !== null && /already published/i.test(errorText)) {
    return publishError(
      'MEKA_ROUTER_VERSION_ALREADY_PUBLISHED',
      `MCPRouter already published v${version} (HTTP 409). Bump the version and publish again.`,
    );
  }
  return publishError(
    'ALREADY_EXISTS',
    `MCPRouter rejected the upload (HTTP 409)${errorText === null ? '' : `: ${errorText}`}.`,
  );
}

export interface MekaRouterHighRiskAuthorization {
  (input: {
    toolName: string;
    args: Record<string, unknown>;
    risk: MekaToolRisk;
  }): Promise<boolean>;
}

const SECRET_KEYS = {
  password: 'meka.router.password',
  sessionToken: 'meka.router.sessionToken',
  clientKey: 'meka.router.clientKey',
  mekaDesignUrl: 'meka.mekadesign.url',
} as const;

export interface MekaSecretVault {
  read(key: string): string | null;
  store(key: string, value: string): void;
  remove(key: string): void;
}

export interface MekaRouterServiceDeps {
  configPath: string;
  beforeAccess?: (allowLegacyReconnect?: boolean) => void;
  vault: MekaSecretVault;
  fetchImpl?: FetchLike;
  client?: MekaRouterClient;
  readFile?: (filePath: string) => Promise<string | null>;
  writeFile?: (filePath: string, content: string) => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
  unlink?: (filePath: string) => Promise<void>;
  mkdir?: (directoryPath: string) => Promise<void>;
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function opaqueEndpointId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex');
}

function hasLegacyMekaDesignKey(endpoint: string): boolean {
  try {
    return new URL(endpoint).searchParams.get('key')?.startsWith('mcp_') === true;
  } catch {
    return false;
  }
}

function findMekaDesignEndpoint(
  routes: unknown[],
  preferredEndpoint: string | null,
  legacyConfigured: boolean,
): string | null {
  const records = routes.filter(isRecord);
  const allEndpoints = [
    ...new Set(
      records
        .map((route) => text(route.endpoint))
        .filter((endpoint): endpoint is string => endpoint !== null),
    ),
  ];
  const namedEndpoints = [
    ...new Set(
      records
        .filter((route) => text(route.clientName)?.toLowerCase() === 'mekadesign')
        .map((route) => text(route.endpoint))
        .filter((endpoint): endpoint is string => endpoint !== null),
    ),
  ];
  if (preferredEndpoint && namedEndpoints.includes(preferredEndpoint)) return preferredEndpoint;
  if (namedEndpoints.length > 0) return namedEndpoints[0];
  if (!legacyConfigured) return null;
  if (preferredEndpoint && allEndpoints.includes(preferredEndpoint)) return preferredEndpoint;
  const legacyEndpoints = allEndpoints.filter(hasLegacyMekaDesignKey);
  return legacyEndpoints.length === 1 ? legacyEndpoints[0] : null;
}

function findMekaDesignToolNames(
  routes: unknown[],
  preferredEndpoint: string | null,
  legacyConfigured: boolean,
): Set<string> {
  const designEndpoint = findMekaDesignEndpoint(routes, preferredEndpoint, legacyConfigured);
  return new Set(
    routes
      .filter(isRecord)
      .filter(
        (route) =>
          text(route.clientName)?.toLowerCase() === 'mekadesign' ||
          (!!designEndpoint && text(route.endpoint) === designEndpoint),
      )
      .map((route) => text(route.toolName))
      .filter((toolName): toolName is string => toolName !== null),
  );
}

function normalizeInstance(raw: JsonRecord): MekaRouterInstance {
  const id = text(raw.id) ?? '';
  const instanceId = text(raw.instanceId) ?? id;
  const workspaceRef = text(raw.workspaceRef);
  const agentType = text(raw.agentType) ?? '';
  const status = text(raw.status);
  const supported = (agentType === 'claude' || agentType === 'codex') && !!id;
  const capabilitiesRaw = isRecord(raw.capabilities) ? raw.capabilities : null;
  const capabilities = capabilitiesRaw
    ? {
        hostEgress: capabilitiesRaw.hostEgress === true,
        ...(capabilitiesRaw.codexExecServer !== undefined
          ? { codexExecServer: capabilitiesRaw.codexExecServer === true }
          : {}),
      }
    : undefined;
  return {
    id,
    instanceId,
    projectId: text(raw.projectId),
    projectName: text(raw.projectName) ?? instanceId,
    projectDescription: text(raw.projectDescription),
    agentType,
    agentMode: text(raw.agentMode) ?? 'ask',
    status,
    workspaceRef,
    supported,
    available: supported && isMekaRouterInstanceAvailable(status),
    remoteHostId: id ? buildMcprRemoteHostId(id) : '',
    workingDir: workspaceRef ?? `/mcpr/${instanceId}`,
    ...(capabilities ? { capabilities } : {}),
  };
}

export function createMekaRouterService(deps: MekaRouterServiceDeps) {
  const client =
    deps.client ??
    createMekaRouterClient({
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      refreshSession: (rejected) => refreshStoredSession(rejected),
    });
  const readFile =
    deps.readFile ??
    (async (filePath: string) => {
      try {
        return await fs.readFile(filePath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    });
  const writeFile =
    deps.writeFile ?? ((filePath, content) => fs.writeFile(filePath, content, 'utf8'));
  const rename = deps.rename ?? ((from, to) => fs.rename(from, to));
  const unlink =
    deps.unlink ??
    (async (filePath) => {
      try {
        await fs.unlink(filePath);
      } catch {
      }
    });
  const mkdir =
    deps.mkdir ??
    ((directoryPath) => fs.mkdir(directoryPath, { recursive: true }).then(() => undefined));
  let sequence = 0;
  let reconnectInFlight: Promise<boolean> | null = null;
  const connectionContext = new AsyncLocalStorage<true>();
  let connectionTail: Promise<void> = Promise.resolve();
  let mekaLocalVcsConnectionEpoch = 0;
  let mekaLocalVcsConnectionChanges = 0;

  function runConnectionChange<T>(change: () => Promise<T>): Promise<T> {
    const result = connectionTail.then(() => connectionContext.run(true, change));
    connectionTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function load(allowLegacyReconnect?: boolean): Promise<JsonRecord> {
    deps.beforeAccess?.(allowLegacyReconnect);
    const content = await readFile(deps.configPath);
    deps.beforeAccess?.(allowLegacyReconnect);
    if (!content) return {};
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) ? parsed : {};
  }

  async function readConnection() {
    const raw = await load();
    const baseUrl = text(raw.routerUrl);
    return {
      raw,
      baseUrl: baseUrl ? client.normalizeBaseUrl(baseUrl) : null,
      token: deps.vault.read(SECRET_KEYS.sessionToken),
      clientKey: deps.vault.read(SECRET_KEYS.clientKey),
      designUrl: deps.vault.read(SECRET_KEYS.mekaDesignUrl),
    };
  }

  function connectionSnapshot() {
    return runConnectionChange(readConnection);
  }

  function checkConnection(
    current: Awaited<ReturnType<typeof readConnection>>,
    baseUrl: string,
    token: string,
  ): void {
    if (current.baseUrl === baseUrl && current.token === token) return;
    const changed = new MekaRouterUnavailableError('account-transition');
    changed.message = 'The MCPRouter connection changed while the request was running. Retry using the current connection.';
    throw changed;
  }

  async function save(
    raw: JsonRecord,
    allowLegacyReconnect?: boolean,
    beforeCommit?: () => void,
  ): Promise<void> {
    deps.beforeAccess?.(allowLegacyReconnect);
    if (typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1) {
      throw new Error(`Meka settings schemaVersion ${raw.schemaVersion} is read-only`);
    }
    const next = {
      ...raw,
      schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1,
    };
    await mkdir(path.dirname(deps.configPath));
    const temp = `${deps.configPath}.tmp-router-${process.pid}-${++sequence}`;
    try {
      await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`);
      deps.beforeAccess?.(allowLegacyReconnect);
      beforeCommit?.();
      await rename(temp, deps.configPath);
    } catch (error) {
      await unlink(temp);
      throw error;
    }
  }

  async function saveConnection(
    raw: JsonRecord,
    changes: ReadonlyArray<readonly [string, string | null]>,
    allowLegacyReconnect?: boolean,
  ): Promise<void> {
    const previous = new Map<string, string | null>();
    try {
      await save(raw, allowLegacyReconnect, () => {
        for (const [key, value] of changes) {
          previous.set(key, deps.vault.read(key));
          if (value === null) deps.vault.remove(key);
          else deps.vault.store(key, value);
        }
      });
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (const [key, value] of previous) {
        try {
          if (value === null) deps.vault.remove(key);
          else deps.vault.store(key, value);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length) {
        throw new AggregateError([error, ...rollbackErrors], 'Could not save or restore MCPRouter credentials');
      }
      throw error;
    }
  }

  async function auth() {
    let current = await connectionSnapshot();
    if ((!current.baseUrl || !current.token || !current.clientKey) && (await reconnectStoredCredentials())) {
      current = await connectionSnapshot();
    }
    const { baseUrl, token, clientKey } = current;
    if (!baseUrl || !token || !clientKey) throw new MekaRouterNotConfiguredError();
    return { ...current, baseUrl, token, clientKey };
  }

  async function sessionAuth(validate?: (raw: JsonRecord) => void) {
    let current = await connectionSnapshot();
    validate?.(current.raw);
    if ((!current.baseUrl || !current.token) && (await reconnectStoredCredentials())) {
      current = await connectionSnapshot();
      validate?.(current.raw);
    }
    const { baseUrl, token } = current;
    if (!baseUrl || !token) throw new MekaRouterNotConfiguredError();
    return { ...current, baseUrl, token };
  }

  async function syncMekaDesignFromRouter(
    baseUrl: string,
    token: string,
  ): Promise<{ designUrl: string | null; routerUrl: string | null; conflict: boolean }> {
    const routes = await client.listRoutes(baseUrl, token);
    return runConnectionChange(async () => {
      const current = await readConnection();
      checkConnection(current, baseUrl, token);
      const { raw, designUrl: previousUrl } = current;
      const routerUrl = findMekaDesignEndpoint(
        routes,
        previousUrl,
        raw.mekadesignConfigured === true,
      );
      if (raw.mekaDesignRouterSyncSuppressed === true && !previousUrl) {
        return { designUrl: null, routerUrl, conflict: false };
      }
      if (previousUrl && routerUrl && previousUrl !== routerUrl) {
        return { designUrl: previousUrl, routerUrl, conflict: true };
      }
      const syncedUrl = previousUrl ?? routerUrl;
      const syncedConfigured = syncedUrl !== null;
      if (previousUrl === syncedUrl && (raw.mekadesignConfigured === true) === syncedConfigured) {
        return { designUrl: syncedUrl, routerUrl, conflict: false };
      }
      await saveConnection(
        { ...raw, mekadesignConfigured: syncedConfigured },
        syncedUrl && !previousUrl ? [[SECRET_KEYS.mekaDesignUrl, syncedUrl]] : [],
      );
      return { designUrl: syncedUrl, routerUrl, conflict: false };
    });
  }

  async function completeConnection(
    baseUrl: string,
    normalizedUsername: string,
    password: string,
    token: string,
    allowLegacyReconnect?: boolean,
  ): Promise<void> {
    const clientKey = await client.ensureClientKey(baseUrl, token);
    deps.beforeAccess?.(allowLegacyReconnect);
    let discoveredRoutes: unknown[] | null = null;
    try {
      discoveredRoutes = await client.listRoutes(baseUrl, token);
    } catch {
    }
    const raw = await load(allowLegacyReconnect);
    const existingMekaDesignUrl = deps.vault.read(SECRET_KEYS.mekaDesignUrl);
    const mekaDesignUrl = discoveredRoutes
      ? findMekaDesignEndpoint(discoveredRoutes, existingMekaDesignUrl, raw.mekadesignConfigured === true)
      : null;
    const effectiveMekaDesignUrl =
      existingMekaDesignUrl ?? (raw.mekaDesignRouterSyncSuppressed === true ? null : mekaDesignUrl);
    mekaLocalVcsConnectionEpoch += 1;
    mekaLocalVcsConnectionChanges += 1;
    try {
      const changes: Array<[string, string]> = [
        [SECRET_KEYS.password, password],
        [SECRET_KEYS.sessionToken, token],
        [SECRET_KEYS.clientKey, clientKey],
      ];
      if (effectiveMekaDesignUrl && effectiveMekaDesignUrl !== existingMekaDesignUrl) {
        changes.push([SECRET_KEYS.mekaDesignUrl, effectiveMekaDesignUrl]);
      }
      await saveConnection({
        ...raw,
        routerUrl: baseUrl,
        routerUsername: normalizedUsername,
        mekadesignConfigured:
          effectiveMekaDesignUrl !== null ||
          (discoveredRoutes === null && raw.mekadesignConfigured === true),
      }, changes, allowLegacyReconnect);
    } finally {
      mekaLocalVcsConnectionChanges -= 1;
    }
  }

  async function reconnectUsing(raw: JsonRecord): Promise<MekaRouterSessionRefreshResult | null> {
    const username = text(raw.routerUsername);
    const password = deps.vault.read(SECRET_KEYS.password);
    if (!username || !password) return null;
    const baseUrl = client.normalizeBaseUrl(text(raw.routerUrl) ?? DEFAULT_MEKA_MCPROUTER_URL);
    const token = await client.login(baseUrl, username, password);
    deps.beforeAccess?.();
    await completeConnection(baseUrl, username, password, token);
    return { baseUrl, token };
  }

  function connectWithCredentials(
    routerUrl: string,
    username: string,
    password: string,
    mode: 'login' | 'register',
  ): Promise<void> {
    return runConnectionChange(async () => {
      deps.beforeAccess?.(true);
      const baseUrl = client.normalizeBaseUrl(routerUrl.trim() || DEFAULT_MEKA_MCPROUTER_URL);
      const normalizedUsername = username.trim();
      if (!normalizedUsername || !password) throw new Error('MCPRouter credentials are required');
      const token = await client[mode](baseUrl, normalizedUsername, password);
      deps.beforeAccess?.(true);
      await completeConnection(baseUrl, normalizedUsername, password, token, true);
    });
  }

  async function reconnectStoredCredentials(): Promise<boolean> {
    if (connectionContext.getStore()) return false;
    if (reconnectInFlight) return reconnectInFlight;
    const attempt = runConnectionChange(async () => (await reconnectUsing(await load())) !== null);
    reconnectInFlight = attempt;
    try {
      return await attempt;
    } finally {
      if (reconnectInFlight === attempt) reconnectInFlight = null;
    }
  }

  async function refreshStoredSession(
    rejected: MekaRouterSessionRefreshResult,
  ): Promise<MekaRouterSessionRefreshResult | null> {
    if (connectionContext.getStore()) return null;
    return runConnectionChange(async () => {
      const current = await readConnection();
      checkConnection(current, rejected.baseUrl, rejected.token);
      return reconnectUsing(current.raw);
    });
  }

  async function saveMekaDesignEndpoint(raw: JsonRecord, url: string): Promise<void> {
    await saveConnection({
      ...raw,
      mekadesignConfigured: true,
      mekaDesignRouterSyncSuppressed: false,
    }, [[SECRET_KEYS.mekaDesignUrl, url]]);
  }

  return {
    async getPluginCapabilityStatus(): Promise<McprStatus> {
      const checkedAt = new Date().toISOString();
      let session: { baseUrl: string; token: string };
      try {
        session = await sessionAuth();
      } catch (error) {
        const status = error instanceof MekaRouterRequestError ? error.status : null;
        return {
          contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
          configured: false,
          remote: status === 401 ? 'expired'
            : error instanceof MekaRouterNotConfiguredError ? 'unauthenticated'
            : 'unavailable',
          checkedAt,
        };
      }
      try {
        await client.getPluginCapabilityStatus(session.baseUrl, session.token);
        return {
          contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
          configured: true,
          remote: 'authenticated',
          checkedAt,
        };
      } catch (error) {
        const status = isRecord(error) && typeof error.status === 'number' ? error.status : 0;
        return {
          contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
          configured: true,
          remote: status === 401 ? 'expired' : 'unavailable',
          checkedAt,
        };
      }
    },

    async callPluginCapability(request: McprCallRequest): Promise<McprCallResponse> {
      const { baseUrl, token } = await sessionAuth();
      return client.callPluginCapability(baseUrl, token, request);
    },

    async callProjectCapability(
      projectId: string,
      route: string,
      input: Record<string, unknown>,
    ): Promise<McprCallResponse> {
      const instanceId = text(input.instanceId);
      const { baseUrl, token } = await sessionAuth((raw) => {
        const bindings = isRecord(raw.projectRemoteInstanceIds) ? raw.projectRemoteInstanceIds : {};
        const selected = bindings[projectId];
        if (!instanceId || !Array.isArray(selected) || !selected.includes(instanceId)) {
          throw new Error(`MCPRouter instance is not bound to project ${projectId}: ${instanceId ?? 'missing'}`);
        }
      });
      return client.callPluginCapability(baseUrl, token, {
        contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
        route,
        scope: 'selected-instance',
        input,
      });
    },

    async downloadBuildArtifact(
      instanceId: string,
      taskId: string,
      relativePath?: string,
    ): Promise<Response> {
      if (!/^[-A-Za-z0-9._]{1,128}$/.test(instanceId))
        throw new Error('Invalid project instance id');
      if (!/^[-A-Za-z0-9._]{1,128}$/.test(taskId)) throw new Error('Invalid build task id');
      if (
        relativePath !== undefined &&
        (!relativePath ||
          relativePath.length > 1024 ||
          relativePath
            .replace(/\\/g, '/')
            .split('/')
            .some((part) => !part || part === '.' || part === '..'))
      ) {
        throw new Error('Invalid build artifact path');
      }
      const { baseUrl, token } = await sessionAuth();
      return relativePath === undefined
        ? client.downloadBuildArtifact(baseUrl, token, instanceId, taskId)
        : client.downloadBuildArtifact(baseUrl, token, instanceId, taskId, relativePath);
    },

    async getSettings(): Promise<MekaRouterSettingsView> {
      try {
        const initial = await connectionSnapshot();
        const { baseUrl, token, clientKey } = initial;
        let current = initial;
        let conflictId: string | null = null;
        if (baseUrl && token && clientKey && !(typeof initial.raw.schemaVersion === 'number' && initial.raw.schemaVersion > 1)) {
          let synced: Awaited<ReturnType<typeof syncMekaDesignFromRouter>> | undefined;
          try {
            synced = await syncMekaDesignFromRouter(baseUrl, token);
          } catch {
          }
          current = await connectionSnapshot();
          if (current.baseUrl === baseUrl && current.token === token && current.designUrl === synced?.designUrl &&
            synced?.conflict && synced.designUrl && synced.routerUrl) {
            conflictId = opaqueEndpointId(`${synced.designUrl}\0${synced.routerUrl}`);
          }
        }
        return {
          configured: !!current.baseUrl && !!current.token && !!current.clientKey,
          routerUrl: current.baseUrl,
          defaultRouterUrl: DEFAULT_MEKA_MCPROUTER_URL,
          routerUsername: text(current.raw.routerUsername),
          mekaDesignConfigured: current.raw.mekadesignConfigured === true && current.designUrl !== null,
          mekaDesignUrl: current.designUrl,
          mekaDesignConflict: conflictId !== null,
          mekaDesignConflictId: conflictId,
        };
      } catch (error) {
        if (!(error instanceof MekaRouterUnavailableError)) throw error;
        return {
          configured: false,
          connectionUnavailable: error.reason,
          routerUrl: null,
          defaultRouterUrl: DEFAULT_MEKA_MCPROUTER_URL,
          routerUsername: null,
          mekaDesignConfigured: false,
          mekaDesignUrl: null,
          mekaDesignConflict: false,
          mekaDesignConflictId: null,
        };
      }
    },

    async getConnectionStatus(): Promise<{ configured: boolean }> {
      const { baseUrl, token, clientKey } = await connectionSnapshot();
      return { configured: !!baseUrl && !!token && !!clientKey };
    },

    async reconnectStored(): Promise<boolean> {
      return reconnectStoredCredentials();
    },

    connect(routerUrl: string, username: string, password: string): Promise<void> {
      return connectWithCredentials(routerUrl, username, password, 'login');
    },

    register(routerUrl: string, username: string, password: string): Promise<void> {
      return connectWithCredentials(routerUrl, username, password, 'register');
    },

    disconnect(): Promise<void> {
      return runConnectionChange(async () => {
        const raw = await load();
        const configuredBaseUrl = text(raw.routerUrl);
        const baseUrl = configuredBaseUrl ? client.normalizeBaseUrl(configuredBaseUrl) : null;
        const token = deps.vault.read(SECRET_KEYS.sessionToken);
        mekaLocalVcsConnectionEpoch += 1;
        mekaLocalVcsConnectionChanges += 1;
        try {
          await saveConnection({
            ...raw,
            routerUrl: null,
            routerUsername: null,
            routeEnabledCache: {},
          }, [
            [SECRET_KEYS.password, null],
            [SECRET_KEYS.sessionToken, null],
            [SECRET_KEYS.clientKey, null],
          ]);
        } finally {
          mekaLocalVcsConnectionChanges -= 1;
        }
        if (baseUrl && token) await client.logout(baseUrl, token);
      });
    },

    async listToolsAndRoutes(): Promise<{ tools: MekaRouterTool[]; routes: MekaRouterRoute[] }> {
      const { baseUrl, token, clientKey } = await auth();
      const [tools, routes] = await Promise.all([
        client.listTools(baseUrl, clientKey),
        client.listRoutes(baseUrl, token),
      ]);
      return {
        tools: tools
          .filter(isRecord)
          .map((tool) => ({
            name: text(tool.name) ?? '',
            ...(text(tool.description) ? { description: text(tool.description)! } : {}),
          }))
          .filter((tool) => tool.name),
        routes: routes
          .filter(isRecord)
          .map((route) => ({
            id: text(route.id) ?? '',
            toolName: text(route.toolName) ?? '',
            endpoint: text(route.endpoint) ?? '',
            clientName: text(route.clientName),
            clientDescription: text(route.clientDescription),
            enabled: route.enabled === true,
          }))
          .filter((route) => route.id),
      };
    },

    async listProjectTools(projectId: string): Promise<Array<Record<string, unknown>>> {
      const { raw, baseUrl, token, clientKey, designUrl } = await auth();
      const bindings = isRecord(raw.projectRemoteInstanceIds) ? raw.projectRemoteInstanceIds : {};
      const selected = bindings[projectId];
      const allowed = new Set(
        Array.isArray(selected)
          ? selected.filter((item): item is string => typeof item === 'string')
          : [],
      );
      const [tools, routes] = await Promise.all([
        client.listTools(baseUrl, clientKey),
        client.listRoutes(baseUrl, token),
      ]);
      const mekaDesignTools = findMekaDesignToolNames(
        routes,
        designUrl,
        raw.mekadesignConfigured === true,
      );
      return tools.filter(isRecord).filter((tool) => {
        if (mekaDesignTools.has(text(tool.name) ?? '')) return false;
        const annotations = isRecord(tool.annotations) ? tool.annotations : {};
        const instanceId = text(annotations.instanceId);
        return instanceId === null || allowed.has(instanceId);
      });
    },

    async callProjectTool(
      projectId: string,
      name: string,
      args: Record<string, unknown>,
      authorizeHighRisk?: MekaRouterHighRiskAuthorization,
    ): Promise<{ content: unknown[]; isError?: boolean }> {
      const { raw, baseUrl, token, clientKey, designUrl } = await auth();
      const bindings = isRecord(raw.projectRemoteInstanceIds) ? raw.projectRemoteInstanceIds : {};
      const selected = bindings[projectId];
      const allowed = new Set(
        Array.isArray(selected)
          ? selected.filter((item): item is string => typeof item === 'string')
          : [],
      );
      const [toolRows, routes] = await Promise.all([
        client.listTools(baseUrl, clientKey),
        client.listRoutes(baseUrl, token),
      ]);
      const mekaDesignTools = findMekaDesignToolNames(
        routes,
        designUrl,
        raw.mekadesignConfigured === true,
      );
      if (mekaDesignTools.has(name)) {
        throw new Error('MekaDesign tools are available only through the direct MekaDesign MCP');
      }
      const tools = toolRows.filter(isRecord);
      const tool = tools.find((entry) => text(entry.name) === name);
      if (!tool) throw new Error(`MCPRouter tool is not available: ${name}`);
      const annotations = isRecord(tool.annotations) ? tool.annotations : {};
      const instanceId = text(annotations.instanceId);
      if (instanceId && !allowed.has(instanceId)) {
        throw new Error(`MCPRouter instance is not bound to project ${projectId}: ${instanceId}`);
      }
      const risk = classifyMekaRouterToolRisk(
        name,
        args,
        annotations.riskLevel ?? annotations.risk,
      );
      if (risk === 'high') {
        const allowedByUser = authorizeHighRisk
          ? await authorizeHighRisk({ toolName: name, args, risk })
          : false;
        if (!allowedByUser) {
          throw new Error('High-risk MCPRouter action requires explicit user approval');
        }
      }
      return client.callTool(baseUrl, clientKey, name, args);
    },

    async setRoute(routeId: string, enabled: boolean): Promise<void> {
      const { baseUrl, token } = await auth();
      await client.setRoute(baseUrl, token, routeId, enabled);
    },

    async connectMekaDesign(endpoint: string): Promise<void> {
      const url = client.normalizeMcpEndpointUrl(endpoint);
      await runConnectionChange(async () => saveMekaDesignEndpoint(await load(), url));
    },

    async useMekaDesignFromRouter(conflictId: string): Promise<void> {
      const { baseUrl, token } = await auth();
      const routes = await client.listRoutes(baseUrl, token);
      await runConnectionChange(async () => {
        const current = await readConnection();
        checkConnection(current, baseUrl, token);
        const { raw, designUrl } = current;
        const url = findMekaDesignEndpoint(routes, null, raw.mekadesignConfigured === true);
        if (!url) throw new Error('MCPRouter does not have a MekaDesign address');
        if (!designUrl || opaqueEndpointId(`${designUrl}\0${url}`) !== conflictId) {
          throw new Error('MekaDesign address conflict changed; refresh settings and confirm again');
        }
        await saveMekaDesignEndpoint(raw, url);
      });
    },

    async disconnectMekaDesign(): Promise<void> {
      await runConnectionChange(async () => {
        const raw = await load();
        await saveConnection({
          ...raw,
          mekadesignConfigured: false,
          mekaDesignRouterSyncSuppressed: true,
        }, [[SECRET_KEYS.mekaDesignUrl, null]]);
      });
    },

    getMekaDesignEndpoint(): string | null {
      try {
        deps.beforeAccess?.();
      } catch (error) {
        if (!(error instanceof MekaRouterUnavailableError)) throw error;
        if (error.reason === 'account-transition') return null;
      }
      return deps.vault.read(SECRET_KEYS.mekaDesignUrl);
    },

    async previewMekaWorkspaceGitReview(
      instanceId: string, attestation: string, submodulePath?: string,
    ): Promise<Response> {
      const { baseUrl, token } = await auth();
      return client.previewMekaWorkspaceGitReview(baseUrl, token, instanceId, attestation, submodulePath);
    },

    async listInstances(): Promise<MekaRouterInstance[]> {
      const { baseUrl, token } = await auth();
      const rows = await client.listInstances(baseUrl, token);
      return rows
        .filter(isRecord)
        .map(normalizeInstance)
        .filter((instance) => instance.id);
    },

    async listTemplates(): Promise<MekaRouterTemplate[]> {
      const { baseUrl, token } = await auth();
      const rows = await client.listTemplates(baseUrl, token);
      return rows
        .filter(isRecord)
        .map((row) => ({
          id: text(row.id) ?? '',
          name: text(row.name) ?? text(row.slug) ?? '',
          description: text(row.description),
        }))
        .filter((template) => template.id && template.name);
    },

    async createInstance(templateId: string, name: string): Promise<MekaRouterInstance> {
      const normalizedName = name.trim();
      if (!ROUTER_INSTANCE_NAME_PATTERN.test(normalizedName)) {
        throw new Error(
          'Instance name must be 2–64 letters, numbers, dots, dashes, or underscores',
        );
      }
      const { baseUrl, token } = await auth();
      const result = (await client.findOrCreateInstance(
        baseUrl,
        token,
        templateId.trim(),
        normalizedName,
      )) as JsonRecord;
      const rawInstance = isRecord(result.instance) ? result.instance : result;
      return normalizeInstance(rawInstance);
    },

    async getMekaLocalVcsRevision(projectId: string, instanceId?: string): Promise<string | null> {
      const generation = sequence;
      const connection = mekaLocalVcsConnectionEpoch;
      const { raw, baseUrl: url, token, clientKey } = await connectionSnapshot();
      if (generation !== sequence || connection !== mekaLocalVcsConnectionEpoch || mekaLocalVcsConnectionChanges) return null;
      const bindings = isRecord(raw.projectRemoteInstanceIds) ? raw.projectRemoteInstanceIds[projectId] : null;
      const ids = new Set(Array.isArray(bindings)
        ? bindings.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []) : []);
      const [boundId] = ids;
      if (!url || !token || !clientKey || ids.size !== 1 || (instanceId !== undefined && boundId !== instanceId)) return null;
      return opaqueEndpointId(JSON.stringify([generation, connection, url, raw.routerUsername, boundId, token, clientKey]));
    },

    async listProjectBindings(projectId: string): Promise<string[]> {
      const raw = await runConnectionChange(load);
      const bindings = isRecord(raw.projectRemoteInstanceIds) ? raw.projectRemoteInstanceIds : {};
      const value = bindings[projectId];
      return Array.isArray(value)
        ? [
            ...new Set(
              value
                .filter((item): item is string => typeof item === 'string' && !!item.trim())
                .map((item) => item.trim()),
            ),
          ]
        : [];
    },

    async setProjectBindings(projectId: string, instanceIds: string[]): Promise<void> {
      await runConnectionChange(async () => {
        const raw = await load();
        const bindings = isRecord(raw.projectRemoteInstanceIds)
          ? { ...raw.projectRemoteInstanceIds }
          : {};
        bindings[projectId] = [...new Set(instanceIds.map((id) => id.trim()).filter(Boolean))];
        await save({ ...raw, projectRemoteInstanceIds: bindings });
      });
    },

    async getTunnelAuth(): Promise<{ baseUrl: string; sessionToken: string }> {
      const { baseUrl, token } = await auth();
      return { baseUrl, sessionToken: token };
    },

    async getMekaPluginUploadInfo(
      pluginId: string,
      version: string,
    ): Promise<MekaDevPluginUploadInfo> {
      const endpoint = '/api/meka-plugins';
      try {
        const { baseUrl, token } = await auth();
        const existing = (await client.listOwnedMekaPlugins(baseUrl, token)).find(
          (plugin) => plugin.ghostId === pluginId,
        );
        return {
          pluginId,
          version,
          existing: existing
            ? {
                pluginResourceId: existing.id,
                currentReleaseId: existing.currentRelease.id,
                currentVersion: existing.currentRelease.version,
                visibility: existing.visibility,
                sharedUsernames: existing.sharedUsernames,
              }
            : null,
        };
      } catch (error) {
        throw toMekaRouterFailureError(error, endpoint);
      }
    },

    async uploadMekaPlugin(
      bytes: Uint8Array,
      pluginId: string,
      version: string,
      visibility: MekaPluginVisibility,
      sharedUsernames: string[],
      expectedCurrentReleaseId: string | null,
    ): Promise<MekaDevPluginUploadResult> {
      const { baseUrl, token } = await auth();
      const normalizedSharedUsernames = [
        ...new Set(sharedUsernames.map((username) => username.trim()).filter(Boolean)),
      ];
      if (visibility === 'shared' && normalizedSharedUsernames.length === 0) {
        throw publishError('INVALID_PARAMS', 'Shared visibility requires at least one username.');
      }
      const existing = (await client.listOwnedMekaPlugins(baseUrl, token)).find(
        (plugin) => plugin.ghostId === pluginId,
      );
      if ((existing?.currentRelease.id ?? null) !== expectedCurrentReleaseId) {
        throw publishError(
          'PRECONDITION_FAILED',
          'The MCPRouter Plugin changed after the upload preview was loaded.',
        );
      }
      const currentVersion = existing?.currentRelease.version ?? null;
      if (
        currentVersion !== null &&
        version.trim() !== currentVersion.trim() &&
        compareMekaPluginVersion(version, currentVersion) < 0
      ) {
        throw publishError(
          'MEKA_ROUTER_VERSION_NOT_NEWER',
          `MCPRouter currently has v${currentVersion}; this package is v${version}. The version must be higher than the published version.`,
        );
      }

      const releasePublished = existing?.currentRelease.version !== version;
      let published: ManagedMekaPlugin | null | undefined;
      if (releasePublished) {
        try {
          published = await client.uploadMekaPlugin(baseUrl, token, bytes, existing?.id ?? null);
        } catch (error) {
          throw toMekaPluginPublishError(error, version) ?? error;
        }
      } else {
        published = existing;
      }
      if (!published) {
        throw publishError('INTERNAL', 'MCPRouter did not return the published Plugin.');
      }
      await client.setMekaPluginAccess(
        baseUrl,
        token,
        published.id,
        visibility,
        visibility === 'shared' ? normalizedSharedUsernames : [],
      );
      return {
        pluginId,
        version,
        visibility,
        releasePublished,
      };
    },

    async getMekaSkillPublishInfo(source: MekaSkillSourcePreview): Promise<MekaSkillPublishInfo> {
      const { baseUrl, token } = await auth();
      const existing = (await client.listOwnedMekaSkills(baseUrl, token)).find(
        (skill) => skill.slug === source.name,
      );
      return {
        source,
        suggestedVersion: nextMekaSkillVersion(existing?.currentRelease.version ?? null),
        existing: existing
          ? {
              skillResourceId: existing.id,
              currentReleaseId: existing.currentRelease.id,
              currentVersion: existing.currentRelease.version,
              visibility: existing.visibility,
              sharedUsernames: existing.sharedUsernames,
            }
          : null,
      };
    },

    async getMekaSkillManagementInfo(skillResourceId: string): Promise<MekaSkillManagementInfo> {
      const { baseUrl, token } = await auth();
      const owned = (await client.listOwnedMekaSkills(baseUrl, token)).find(
        (skill) => skill.id === skillResourceId,
      );
      if (!owned) {
        throw publishError('NOT_FOUND', 'The MCPRouter Skill is not owned by this account.');
      }
      return {
        skillResourceId: owned.id,
        slug: owned.slug,
        name: owned.name,
        currentReleaseId: owned.currentRelease.id,
        currentVersion: owned.currentRelease.version,
        visibility: owned.visibility,
        sharedUsernames: owned.sharedUsernames,
      };
    },

    async updateMekaSkillAccess(
      skillResourceId: string,
      expectedCurrentReleaseId: string,
      visibility: MekaSkillVisibility,
      sharedUsernames: string[],
    ): Promise<MekaSkillManagementInfo> {
      const { baseUrl, token } = await auth();
      const normalizedSharedUsernames = [
        ...new Set(sharedUsernames.map((username) => username.trim()).filter(Boolean)),
      ];
      if (visibility === 'shared' && normalizedSharedUsernames.length === 0) {
        throw publishError('INVALID_PARAMS', 'Shared visibility requires at least one username.');
      }
      const owned = (await client.listOwnedMekaSkills(baseUrl, token)).find(
        (skill) => skill.id === skillResourceId,
      );
      if (!owned) {
        throw publishError('NOT_FOUND', 'The MCPRouter Skill is not owned by this account.');
      }
      if (owned.currentRelease.id !== expectedCurrentReleaseId) {
        throw publishError(
          'PRECONDITION_FAILED',
          'The MCPRouter Skill changed after management details were loaded.',
        );
      }
      const updated = await client.setMekaSkillAccess(
        baseUrl,
        token,
        owned.id,
        visibility,
        visibility === 'shared' ? normalizedSharedUsernames : [],
      );
      return {
        skillResourceId: updated.id,
        slug: updated.slug,
        name: updated.name,
        currentReleaseId: updated.currentRelease.id,
        currentVersion: updated.currentRelease.version,
        visibility: updated.visibility,
        sharedUsernames: updated.sharedUsernames,
      };
    },

    async deleteMekaSkill(
      skillResourceId: string,
      expectedCurrentReleaseId: string,
    ): Promise<void> {
      const { baseUrl, token } = await auth();
      const owned = (await client.listOwnedMekaSkills(baseUrl, token)).find(
        (skill) => skill.id === skillResourceId,
      );
      if (!owned) {
        throw publishError('NOT_FOUND', 'The MCPRouter Skill is not owned by this account.');
      }
      if (owned.currentRelease.id !== expectedCurrentReleaseId) {
        throw publishError(
          'PRECONDITION_FAILED',
          'The MCPRouter Skill changed after management details were loaded.',
        );
      }
      await client.deleteMekaSkill(baseUrl, token, owned.id);
    },

    async uploadMekaSkill(
      bytes: Uint8Array,
      source: MekaSkillSourcePreview,
      version: string,
      extraDescription: string,
      visibility: MekaSkillVisibility,
      sharedUsernames: string[],
      expectedCurrentReleaseId: string | null,
    ): Promise<MekaSkillPublishResult> {
      const { baseUrl, token } = await auth();
      const normalizedSharedUsernames = [
        ...new Set(sharedUsernames.map((username) => username.trim()).filter(Boolean)),
      ];
      if (visibility === 'shared' && normalizedSharedUsernames.length === 0) {
        throw publishError('INVALID_PARAMS', 'Shared visibility requires at least one username.');
      }
      const existing = (await client.listOwnedMekaSkills(baseUrl, token)).find(
        (skill) => skill.slug === source.name,
      );
      if ((existing?.currentRelease.id ?? null) !== expectedCurrentReleaseId) {
        throw publishError(
          'PRECONDITION_FAILED',
          'The MCPRouter Skill changed after the upload preview was loaded.',
        );
      }
      const releasePublished = existing?.currentRelease.version !== version;
      const published = releasePublished
        ? await client.uploadMekaSkill(
            baseUrl,
            token,
            bytes,
            existing?.id ?? null,
            extraDescription,
          )
        : existing;
      if (!published) {
        throw publishError('INTERNAL', 'MCPRouter did not return the published Skill.');
      }
      await client.setMekaSkillAccess(
        baseUrl,
        token,
        published.id,
        visibility,
        visibility === 'shared' ? normalizedSharedUsernames : [],
      );
      return {
        skillId: source.name,
        version,
        visibility,
        releasePublished,
      };
    },

    async getPluginRegistryAccess(): Promise<{
      baseUrl: string;
      clientKey: string | null;
    }> {
      let current: Awaited<ReturnType<typeof readConnection>>;
      try {
        current = await connectionSnapshot();
      } catch (error) {
        if (!(error instanceof MekaRouterUnavailableError)) throw error;
        return { baseUrl: client.normalizeBaseUrl(DEFAULT_MEKA_MCPROUTER_URL), clientKey: null };
      }
      const { baseUrl: configuredBaseUrl, token, clientKey } = current;
      const baseUrl = configuredBaseUrl ?? client.normalizeBaseUrl(DEFAULT_MEKA_MCPROUTER_URL);
      return {
        baseUrl,
        clientKey: configuredBaseUrl && token && clientKey ? clientKey : null,
      };
    },
  };
}

export type MekaRouterService = ReturnType<typeof createMekaRouterService>;
