import { isValidGhostId, isValidGhostNetworkHostPattern } from '../../shared/ghost.js';
import type { GhostManifest } from '../../shared/ghost.js';
import { hasDeliveryNamespace, parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import type { PluginMarketInstallationRecord } from '../plugin-market/ledger.js';
import { matchesPendingLegacyForge } from './ghostFirstPartyPrivilege.js';
import { withMekaPsbHostRuntimeDeclarations } from './mekaPsbHostOverride.js';
import {
  verifyInstalledMarketManifest,
  type InstalledMarketManifestIdentity,
} from '../plugin-market/installedManifestIdentity.js';
import { PLUGIN_MEMBER_PUBLISHER_GHOST_ID } from '../plugin-publisher/types.js';

export interface ConnectionAudienceIdentity {
  membershipId: string;
  membershipKind: 'personal' | 'org';
  orgId: string | null;
  orgSlug: string | null;
}

export interface ConnectionAudienceResolution {
  membershipId: string;
  audience: string;
  pluginSlug: string;
  allowedHosts: readonly string[];
}

export interface ConnectionAudienceResolver {
  resolve(
    ghostId: string,
    identity: ConnectionAudienceIdentity,
  ): ConnectionAudienceResolution | null;
}

const ORG_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PLUGIN_SLUG_RE = /^[a-z][a-z0-9-]{0,31}$/;
const MEKA_DEV_RUNTIME_PREFIX = 'meka-dev-';
const MEKA_DEV_RUNTIME_ID_RE = /^meka-dev-(.+)-[a-f0-9]{8}$/;
const LOCAL_OIDC_ALLOWLIST_GHOST_ID = 'mivo-canvas';
const LOCAL_OIDC_ALLOWLIST_HOST = 'mivo-canvas.dsworks.cn';

export const RESERVED_CONNECTION_PLUGIN_SLUGS = Object.freeze([
  PLUGIN_MEMBER_PUBLISHER_GHOST_ID,
  'xd-publisher',
] as const);

export function isReservedConnectionPluginSlug(ghostId: string): boolean {
  return (RESERVED_CONNECTION_PLUGIN_SLUGS as readonly string[]).includes(ghostId);
}

export function isConnectionSecretReady(
  injectHosts: readonly string[],
  resolution: ConnectionAudienceResolution | null,
): boolean {
  return resolution !== null && injectHosts.some((host) => resolution.allowedHosts.includes(host));
}

export function declaredOidcTokenHosts(manifest: GhostManifest): string[] {
  return [
    ...new Set(
      (manifest.network?.secrets ?? [])
        .filter((secret) => secret.source === 'oidc-token')
        .flatMap((secret) => secret.inject.hosts ?? [])
        .filter((host) => isValidGhostNetworkHostPattern(host) && !host.startsWith('*.') && !host.includes('://')),
    ),
  ];
}

export type MarketInstallationLookup =
  | { kind: 'absent' }
  | { kind: 'found'; record: PluginMarketInstallationRecord }
  | { kind: 'invalid' };

export interface LoadConnectionAudienceResolverOptions {
  readInstalledManifestIdentity(ghostId: string): InstalledMarketManifestIdentity | null;
  readMarketInstallation(
    ghostId: string,
  ): PluginMarketInstallationRecord | MarketInstallationLookup | null;
  readMekaMarketInstallation?(ghostId: string): MarketInstallationLookup | null;
  isTrustedBundledGhostId?(id: string): boolean;
  readApprovedPackageSha256?(ghostId: string): string | null;
  readInstallOrigin?(ghostId: string): 'manual' | 'agent-forge';
  readInstallNamespace?(ghostId: string): string | null | undefined;
  readNamespaceState?(ghostId: string): 'confirmed' | 'pending' | 'unconfirmed' | 'unknown';
  isPendingLegacyNamespace?(ghostId: string): boolean;
  isPendingLegacyForge?(ghostId: string): boolean;
  lookupOrganizationPrefix?(
    orgId: string,
  ): { kind: 'known'; pluginPrefix: string | null } | { kind: 'absent' } | { kind: 'unavailable' };
  mekaPsbHostOverride?: string | null;
  mekaDevPluginLogicalId?(runtimeId: string): string | null;
  log?: {
    info: (msg: string, meta?: Record<string, unknown>) => void;
    warn: (msg: string, meta?: Record<string, unknown>) => void;
  };
}

export function loadConnectionAudienceResolver(
  options: LoadConnectionAudienceResolverOptions,
): ConnectionAudienceResolver {
  return {
    resolve(ghostId, identity) {
      const pluginSlug = parsePluginInstanceId(ghostId)?.ghostId ?? ghostId;
      const reject = (reason: string, extra?: Record<string, unknown>): null => {
        options.log?.warn('ghost Connection audience resolution rejected', {
          ghostId,
          pluginSlug,
          reason,
          ...(extra ?? {}),
        });
        return null;
      };
      if (!isValidGhostId(pluginSlug) || !PLUGIN_SLUG_RE.test(pluginSlug)) {
        return reject('plugin-id-invalid');
      }
      if (isReservedConnectionPluginSlug(pluginSlug)) {
        return reject('plugin-id-reserved');
      }
      if (identity.membershipKind !== 'org') return reject('membership-not-org');
      if (!identity.membershipId) return reject('membership-id-empty');
      if (!identity.orgId) return reject('org-id-unavailable');
      if (!identity.orgSlug || !ORG_SLUG_RE.test(identity.orgSlug)) {
        return reject('org-slug-unavailable');
      }

      const finish = (
        manifest: GhostManifest,
        audiencePluginSlug: string = pluginSlug,
        audit: Record<string, unknown> = {},
      ): ConnectionAudienceResolution | null => {
        const allowedHosts = withMekaPsbHostRuntimeDeclarations(
          declaredOidcTokenHosts(manifest),
          options.mekaPsbHostOverride ?? null,
        );
        if (allowedHosts.length === 0) return reject('oidc-host-declaration-missing');
        const audience = `${identity.orgSlug}:${audiencePluginSlug}`;
        if (audience.length > 64) return reject('audience-too-long');
        options.log?.info('ghost Connection audience resolved', {
          ghostId,
          pluginSlug,
          allowedHostCount: allowedHosts.length,
          ...(audiencePluginSlug === pluginSlug ? {} : { audiencePluginSlug }),
          ...audit,
        });
        return {
          membershipId: identity.membershipId,
          audience,
          pluginSlug,
          allowedHosts,
        };
      };

      const readManifestIdentity = (): InstalledMarketManifestIdentity | null => {
        try {
          return options.readInstalledManifestIdentity(ghostId);
        } catch {
          return null;
        }
      };

      const resolveMekaDevLogicalPluginId = (
        runtimeId: string,
      ): { pluginId: string; source: 'registry' | 'parsed' } | null => {
        let fromRegistry: string | null = null;
        try {
          fromRegistry = options.mekaDevPluginLogicalId?.(runtimeId) ?? null;
        } catch {
          fromRegistry = null;
        }
        if (fromRegistry) return { pluginId: fromRegistry, source: 'registry' };
        const match = MEKA_DEV_RUNTIME_ID_RE.exec(runtimeId);
        return match ? { pluginId: match[1]!, source: 'parsed' } : null;
      };

      const resolveMekaDevInstall = (): ConnectionAudienceResolution | null | undefined => {
        const instance = parsePluginInstanceId(ghostId);
        if (
          instance === null ||
          instance.namespace !== null ||
          !instance.ghostId.startsWith(MEKA_DEV_RUNTIME_PREFIX)
        ) {
          return undefined;
        }
        const runtimeId = instance.ghostId;
        const logical = resolveMekaDevLogicalPluginId(runtimeId);
        if (logical === null) {
          return reject('meka-dev-logical-id-unavailable', {
            runtimeId,
            logicalIdSource: 'unavailable',
          });
        }
        if (!isValidGhostId(logical.pluginId) || !PLUGIN_SLUG_RE.test(logical.pluginId)) {
          return reject('meka-dev-logical-id-unavailable', {
            runtimeId,
            logicalIdSource: logical.source,
          });
        }
        if (logical.source !== 'registry') {
          return reject('meka-dev-logical-id-unregistered', {
            runtimeId,
            parsedPluginId: logical.pluginId,
            logicalIdSource: logical.source,
          });
        }
        const logicalPluginId = logical.pluginId;
        const audit = { runtimeId, pluginId: logicalPluginId, logicalIdSource: logical.source };
        if (isReservedConnectionPluginSlug(logicalPluginId)) {
          return reject('plugin-id-reserved', audit);
        }
        const installed = readManifestIdentity();
        if (!installed) return reject('plugin-not-installed', audit);
        if (installed.manifest.id !== runtimeId) {
          return reject('plugin-id-mismatch', audit);
        }
        let approvedSha: string | null;
        try {
          approvedSha = options.readApprovedPackageSha256?.(ghostId) ?? null;
        } catch {
          approvedSha = null;
        }
        if (!approvedSha || !/^[a-f0-9]{64}$/.test(approvedSha)) {
          return reject('meka-dev-install-not-approved', audit);
        }
        if (declaredOidcTokenHosts(installed.manifest).length === 0) {
          return reject('meka-dev-install-oidc-host-missing', audit);
        }
        return finish(installed.manifest, logicalPluginId, {
          ...audit,
          reason: 'meka-dev-install-eligible',
        });
      };

      const forgeOrigin = options.readInstallOrigin?.(ghostId);
      if (forgeOrigin === 'agent-forge') {
        const namespaceState = options.readNamespaceState?.(ghostId);
        if (namespaceState === 'unconfirmed') return reject('installed-namespace-unconfirmed');
        const parsedNamespace = parsePluginInstanceId(ghostId)?.namespace ?? null;
        const recordedNamespace = options.readInstallNamespace?.(ghostId);
        const namespace = recordedNamespace !== undefined ? recordedNamespace : parsedNamespace;
        let pendingLegacyForCurrentOrg = false;
        if (recordedNamespace === undefined && parsedNamespace === null) {
          try {
            const prefix = options.lookupOrganizationPrefix?.(identity.orgId);
            pendingLegacyForCurrentOrg = prefix?.kind === 'known' && matchesPendingLegacyForge(
              pluginSlug,
              namespace,
              options.isPendingLegacyForge?.(ghostId) === true,
              prefix.pluginPrefix,
            );
          } catch {
            pendingLegacyForCurrentOrg = false;
          }
        }
        if (identity.orgSlug && (namespace === identity.orgSlug || pendingLegacyForCurrentOrg)) {
          const approvedSha = options.readApprovedPackageSha256?.(ghostId) ?? null;
          if (!approvedSha || !/^[a-f0-9]{64}$/.test(approvedSha)) {
            return reject('forge-package-sha-missing');
          }
          const identitySnapshot = readManifestIdentity();
          if (!identitySnapshot) return reject('plugin-not-installed');
          if (identitySnapshot.manifest.id !== pluginSlug) return reject('plugin-id-mismatch');
          return finish(identitySnapshot.manifest);
        }
      }

      const temporaryRootMivoCanvas = (): boolean => {
        if (pluginSlug !== LOCAL_OIDC_ALLOWLIST_GHOST_ID) return false;
        const parsed = parsePluginInstanceId(ghostId);
        if (!parsed || parsed.namespace !== null) return false;
        let recordedNamespace: string | null | undefined;
        try {
          recordedNamespace = options.readInstallNamespace?.(ghostId);
        } catch {
          return false;
        }
        return recordedNamespace === undefined || recordedNamespace === null;
      };

      const resolveMekaChannelInstall = (): ConnectionAudienceResolution | null | undefined => {
        let record: PluginMarketInstallationRecord | null = null;
        if (options.readMekaMarketInstallation) {
          let lookup: MarketInstallationLookup | null;
          try {
            lookup = options.readMekaMarketInstallation(ghostId);
          } catch {
            return reject('meka-market-installation-read-failed');
          }
          if (lookup?.kind === 'invalid') return reject('meka-market-installation-invalid');
          if (lookup?.kind === 'found') record = lookup.record;
        }
        const instance = parsePluginInstanceId(ghostId);
        const rootNamespace = instance !== null && instance.namespace === null;
        let bundled = false;
        if (rootNamespace && options.isTrustedBundledGhostId) {
          try {
            bundled = options.isTrustedBundledGhostId(pluginSlug) === true;
          } catch {
            bundled = false;
          }
        }
        if (!bundled && record === null) return undefined;
        if (record !== null) {
          if (!record.installed) return reject('meka-market-installation-missing');
          if (record.ghostId !== pluginSlug) {
            return reject('meka-market-installation-ghost-mismatch');
          }
          if (record.source !== 'market') {
            return reject('meka-market-installation-untrusted');
          }
          if (hasDeliveryNamespace(record) && record.namespace !== null) {
            return reject('meka-market-installation-namespace-unsupported');
          }
        }
        let approvedSha: string | null;
        try {
          approvedSha = options.readApprovedPackageSha256?.(ghostId) ?? null;
        } catch {
          return reject('meka-package-sha-unavailable');
        }
        if (!approvedSha || !/^[a-f0-9]{64}$/.test(approvedSha)) {
          return reject('meka-package-sha-missing');
        }
        const installed = readManifestIdentity();
        if (!installed) return reject('plugin-not-installed');
        if (installed.manifest.id !== pluginSlug) return reject('plugin-id-mismatch');
        if (record !== null) {
          if (record.rawManifestSha256 === undefined && record.manifestDigest === undefined) {
            return reject('meka-market-manifest-identity-missing');
          }
          if (!verifyInstalledMarketManifest(record, installed)) {
            return reject('meka-market-manifest-identity-mismatch');
          }
        }
        return finish(installed.manifest);
      };

      let installation: PluginMarketInstallationRecord | null = null;
      try {
        const lookup = options.readMarketInstallation(ghostId);
        if (
          lookup &&
          typeof lookup === 'object' &&
          'kind' in lookup &&
          (lookup.kind === 'absent' || lookup.kind === 'found' || lookup.kind === 'invalid')
        ) {
          if (lookup.kind === 'invalid') return reject('market-installation-invalid');
          if (lookup.kind === 'found') installation = lookup.record;
        } else {
          installation = lookup;
        }
      } catch {
        return reject('market-installation-read-failed');
      }
      if (!installation) {
        const developmentResolution = resolveMekaDevInstall();
        if (developmentResolution !== undefined) return developmentResolution;
        if (temporaryRootMivoCanvas()) {
          const allowlisted = readManifestIdentity();
          if (!allowlisted) return reject('plugin-not-installed');
          if (allowlisted.manifest.id !== pluginSlug) return reject('plugin-id-mismatch');
          const allowlistedHosts = declaredOidcTokenHosts(allowlisted.manifest);
          if (
            allowlistedHosts.length !== 1 ||
            allowlistedHosts[0] !== LOCAL_OIDC_ALLOWLIST_HOST
          ) {
            return reject('oidc-host-not-allowlisted');
          }
          return finish(allowlisted.manifest);
        }
        const mekaResolution = resolveMekaChannelInstall();
        if (mekaResolution !== undefined) return mekaResolution;
        return reject('market-installation-missing');
      }
      if (!installation.installed) return reject('market-installation-missing');
      if (installation.source !== 'market') return reject('market-installation-untrusted');
      if (installation.scope !== 'organization') {
        return reject('market-installation-not-organization');
      }
      if (installation.organizationId !== identity.orgId) {
        return reject('market-installation-org-mismatch');
      }
      if (hasDeliveryNamespace(installation)) {
        let installedNamespace: string | null | undefined;
        try {
          installedNamespace = options.readInstallNamespace?.(ghostId);
        } catch {
          return reject('installed-namespace-unavailable');
        }
        const pendingLegacyRoot =
          installedNamespace === undefined &&
          options.isPendingLegacyNamespace?.(ghostId) === true;
        if (
          (!pendingLegacyRoot && installedNamespace !== installation.namespace) ||
          (installation.namespace !== null && identity.orgSlug != null &&
            installation.namespace !== identity.orgSlug)
        ) {
          return reject('market-installation-namespace-mismatch');
        }
      }
      if (!installation.rawManifestSha256 && !installation.manifestDigest) {
        return reject('market-manifest-identity-missing');
      }

      let identitySnapshot: InstalledMarketManifestIdentity | null = null;
      try {
        identitySnapshot = options.readInstalledManifestIdentity(ghostId);
      } catch {
        return reject('installed-manifest-read-failed');
      }
      if (!identitySnapshot) return reject('plugin-not-installed');
      if (identitySnapshot.manifest.id !== pluginSlug) return reject('plugin-id-mismatch');
      if (!verifyInstalledMarketManifest(installation, identitySnapshot)) {
        return reject('installed-manifest-identity-mismatch');
      }
      return finish(identitySnapshot.manifest);
    },
  };
}
