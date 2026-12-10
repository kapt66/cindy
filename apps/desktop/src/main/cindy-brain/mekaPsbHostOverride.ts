import { ghostNetworkTargetMatches } from '../../shared/ghost.js';

export const MEKA_PSB_HOST = 'mekabot.meka.pawdy.fun';

export const MEKA_PSB_TEST_HOST = 'mekabot-test.meka.pawdy.fun';

export const MEKA_PSB_HOST_ENV = 'CINDY_MEKA_PSB_HOST';

export type MekaPsbHostOverrideResolution =
  | { kind: 'off' }
  | { kind: 'formal' }
  | { kind: 'test'; host: typeof MEKA_PSB_TEST_HOST }
  | { kind: 'rejected'; value: string };

export function resolveMekaPsbHostOverride(raw: unknown): MekaPsbHostOverrideResolution {
  if (typeof raw !== 'string') return { kind: 'off' };
  const value = raw.trim().toLowerCase();
  if (value.length === 0) return { kind: 'off' };
  if (value === MEKA_PSB_TEST_HOST) return { kind: 'test', host: MEKA_PSB_TEST_HOST };
  if (value === MEKA_PSB_HOST) return { kind: 'formal' };
  return { kind: 'rejected', value: raw };
}

export function readMekaPsbHostOverride(env: NodeJS.ProcessEnv = process.env): {
  host: string | null;
  resolution: MekaPsbHostOverrideResolution;
} {
  const resolution = resolveMekaPsbHostOverride(env[MEKA_PSB_HOST_ENV]);
  return {
    host: resolution.kind === 'test' ? resolution.host : null,
    resolution,
  };
}

export function manifestDeclaresMekaPsbHost(
  patterns: readonly string[],
  host: string | null,
): boolean {
  if (!host) return false;
  let target: URL;
  try {
    target = new URL(`https://${host}/`);
  } catch {
    return false;
  }
  return patterns.some(
    (pattern) => typeof pattern === 'string' && ghostNetworkTargetMatches(pattern, target),
  );
}

export function withMekaPsbHostRuntimeDeclarations(
  patterns: readonly string[],
  overrideHost: string | null,
): readonly string[] {
  if (!overrideHost || patterns.includes(overrideHost)) return patterns;
  if (!manifestDeclaresMekaPsbHost(patterns, MEKA_PSB_HOST)) return patterns;
  return [...patterns, overrideHost];
}

export function rewriteMekaPsbHost(target: URL, host: string | null): URL {
  if (!host) return target;
  if (target.protocol !== 'https:' || target.port !== '' || target.hostname !== MEKA_PSB_HOST) {
    return target;
  }
  const rewritten = new URL(target.toString());
  rewritten.hostname = host;
  return rewritten;
}

export interface MekaPsbHostDeclarationPatch {
  manifest: Record<string, unknown>;
  addedHosts: string[];
  addedInjectHosts: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function withMekaPsbHostDeclarations(
  manifest: Record<string, unknown>,
  host: string | null,
): MekaPsbHostDeclarationPatch | null {
  if (!host) return null;
  const network = manifest.network;
  if (!isPlainObject(network)) return null;
  const hosts: readonly unknown[] = Array.isArray(network.hosts) ? network.hosts : [];
  if (!manifestDeclaresMekaPsbHost(hosts.filter((entry): entry is string => typeof entry === 'string'), MEKA_PSB_HOST)) {
    return null;
  }

  const addedHosts: string[] = [];
  const nextHosts = [...hosts];
  if (!nextHosts.includes(host)) {
    nextHosts.push(host);
    addedHosts.push(host);
  }

  let addedInjectHosts = 0;
  const secrets: readonly unknown[] = Array.isArray(network.secrets) ? network.secrets : [];
  const nextSecrets = secrets.map((secret) => {
    if (!isPlainObject(secret)) return secret;
    if (secret.source === 'gh-cli') return secret;
    const inject = secret.inject;
    if (!isPlainObject(inject)) return secret;
    if (!Array.isArray(inject.hosts)) return secret;
    if (inject.hosts.includes(host)) return secret;
    addedInjectHosts += 1;
    return { ...secret, inject: { ...inject, hosts: [...inject.hosts, host] } };
  });

  if (addedHosts.length === 0 && addedInjectHosts === 0) return null;
  return {
    manifest: {
      ...manifest,
      network: {
        ...network,
        hosts: nextHosts,
        ...(secrets.length > 0 ? { secrets: nextSecrets } : {}),
      },
    },
    addedHosts,
    addedInjectHosts,
  };
}
