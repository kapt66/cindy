import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { P4CliDiagnostic } from './p4CliDiscovery.js';
import { containsPath, pathKey } from './p4WorkspaceFiles.js';

export const P4_CLIENT_LIST_TIMEOUT_MS = 8_000;
const CLIENT_LIST_TTL_MS = 30_000;
const CLIENT_LIST_CACHE_LIMIT = 16;
type ClientRecord = Record<string, string>;
export type P4ClientResolution = { resolvedClient: string; autoResolved: boolean };
const clientLists = new Map<string, { expiresAt: number; rows: ClientRecord[] }>();

function knownClient(name: string | undefined): name is string {
  return Boolean(name && name !== '*unknown*');
}

async function canonicalDirectory(value: string): Promise<string> {
  const normalized = path.resolve(value);
  return path.resolve(await realpath(normalized).catch(() => normalized));
}

export async function p4ClientRootCovers(root: string, directory: string): Promise<boolean> {
  return (await coveringDepth(root, await canonicalDirectory(directory))) >= 0;
}

async function coveringDepth(root: string, directory: string): Promise<number> {
  if (!path.isAbsolute(root) || /[\p{Cc}]/u.test(root)) return -1;
  if (process.platform === 'win32') {
    if (!/^(?:[a-z]:[\\/]|[\\/]{2}(?![?.][\\/])[^\\/:<>"|?*]+[\\/][^\\/:<>"|?*]+)/iu.test(root) ||
      /[:<>"|?*]/u.test(root.slice(2))) return -1;
    const volume = (value: string) => pathKey(path.parse(path.normalize(value)).root);
    if (volume(root) !== volume(directory)) return -1;
  }
  const canonical = await canonicalDirectory(root);
  return containsPath(canonical, directory) ? canonical.slice(path.parse(canonical).root.length).split(path.sep).filter(Boolean).length : -1;
}

function noClient(configured: boolean): P4CliDiagnostic {
  return configured
    ? new P4CliDiagnostic('P4 workspace does not match the client view', undefined, 'P4_NOT_IN_CLIENT_VIEW')
    : new P4CliDiagnostic('P4 workspace client is not configured', undefined, 'P4_CLIENT_UNCONFIGURED');
}

async function listClients(user: string, key: string | undefined, read: (user: string) => Promise<ClientRecord[]>) {
  const cached = key && clientLists.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.rows;
  const rows = await read(user);
  if (key) {
    clientLists.delete(key);
    if (clientLists.size >= CLIENT_LIST_CACHE_LIMIT) clientLists.delete(clientLists.keys().next().value!);
    clientLists.set(key, { rows, expiresAt: Date.now() + CLIENT_LIST_TTL_MS });
  }
  return rows;
}

export async function resolveP4ClientForDirectory(input: {
  directory: string; info: ClientRecord; explicitWorkspaceClient?: boolean; cacheScope?: string;
  readClients: (user: string) => Promise<ClientRecord[]>; signal?: AbortSignal;
}): Promise<P4ClientResolution> {
  const { directory, info, explicitWorkspaceClient, cacheScope, readClients, signal } = input;
  signal?.throwIfAborted();
  const configured = knownClient(info.clientName);
  if (!info.userName) throw noClient(false);
  const currentDirectory = await canonicalDirectory(directory);
  if (configured && (info.clientRoot === undefined || await coveringDepth(info.clientRoot, currentDirectory) >= 0)) {
    return { resolvedClient: info.clientName, autoResolved: false };
  }
  if (explicitWorkspaceClient) throw noClient(configured);
  const host = (info.clientHost || hostname()).toLowerCase();
  const key = cacheScope && info.serverAddress
    ? JSON.stringify([cacheScope, info.serverAddress, info.serverID, info.userName, host]) : undefined;
  const rows = await listClients(info.userName, key, readClients);
  const local = new Map<string, number>(), hostless = new Map<string, number>();
  for (const row of rows) {
    const name = row.client;
    if (!knownClient(name) || !/^[^\s\p{Cc}\\/]+$/u.test(name)) continue;
    const rowHost = (row.Host ?? '').toLowerCase();
    if (rowHost && rowHost !== host) continue;
    const candidates = rowHost ? local : hostless;
    for (const [field, root] of Object.entries(row)) {
      if (field !== 'Root' && !/^AltRoots\d+$/u.test(field)) continue;
      signal?.throwIfAborted();
      const depth = await coveringDepth(root, currentDirectory);
      if (depth >= 0 && depth > (candidates.get(name) ?? -1)) candidates.set(name, depth);
    }
  }
  signal?.throwIfAborted();
  const ordered = [...(local.size ? local : hostless)].sort((a, b) => b[1] - a[1]);
  const best = ordered[0];
  if (!best) throw noClient(configured);
  if (ordered[1]?.[1] === best[1]) {
    throw new P4CliDiagnostic('Multiple P4 clients match this workspace. Set P4CLIENT in .p4config.', undefined, 'P4_CLIENT_AMBIGUOUS');
  }
  return { resolvedClient: best[0], autoResolved: true };
}
