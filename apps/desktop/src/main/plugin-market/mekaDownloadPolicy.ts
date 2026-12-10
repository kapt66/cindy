import type { GhostManifest } from '../../shared/ghost.js';

export const MEKA_PLUGIN_MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;
export const MEKA_NODE_PLUGIN_MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024;

export function resolveMekaPluginMaxDownloadBytes(
  manifest: GhostManifest,
): number {
  return manifest.node
    ? MEKA_NODE_PLUGIN_MAX_DOWNLOAD_BYTES
    : MEKA_PLUGIN_MAX_DOWNLOAD_BYTES;
}
