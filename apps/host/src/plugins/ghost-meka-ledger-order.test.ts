import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PluginMarketLedger } from '../../../desktop/src/main/plugin-market/ledger.js';
import type { InstalledGhost } from '../../../desktop/src/shared/ghost.js';
import { installedGhostStoragePart } from '../../../desktop/src/shared/pluginIdentity.js';
import {
  readMergedGhostComposerOrderHints,
  readMergedMarketGhostUpdatedAtById,
} from './ghosts-ipc-service.js';

test('merges plugin-market/meka-ledger.v1.json update timestamps alongside ledger.v1.json', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-meka-ledger-order-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const primaryPath = path.join(root, 'ledger.v1.json');
  const mekaPath = path.join(root, 'meka-ledger.v1.json');
  const primaryTime = '2026-08-01T00:00:00.000Z';
  const mekaTime = '2026-09-15T12:30:00.000Z';

  const primaryLedger = new PluginMarketLedger(primaryPath);
  primaryLedger.upsertInstallation({
    pluginId: 'public-plugin',
    ghostId: 'public-plugin',
    releaseId: 'rel-1',
    version: '1.0.0',
    sha256: 'a'.repeat(64),
    scope: 'public',
    organizationId: null,
    source: 'market',
    installed: true,
    updatedAt: primaryTime,
  });

  const mekaLedger = new PluginMarketLedger(mekaPath);
  mekaLedger.upsertInstallation({
    pluginId: 'meka-plugin',
    ghostId: 'meka-plugin',
    releaseId: 'rel-2',
    version: '2.0.0',
    sha256: 'b'.repeat(64),
    scope: 'organization',
    organizationId: 'xd',
    namespace: 'xd',
    source: 'market',
    installed: true,
    updatedAt: mekaTime,
  });

  const ghosts: InstalledGhost[] = [
    {
      dir: path.join(root, 'public-plugin'),
      enabled: true,
      manifest: { id: 'public-plugin', name: 'Public', version: '1.0.0' },
    } as InstalledGhost,
    {
      dir: path.join(root, 'meka-plugin'),
      enabled: true,
      namespace: 'xd',
      manifest: { id: 'meka-plugin', name: 'Meka', version: '2.0.0' },
    } as InstalledGhost,
  ];

  const merged = readMergedMarketGhostUpdatedAtById(ghosts, [primaryPath, mekaPath]);
  assert.equal(merged.get(installedGhostStoragePart(ghosts[0]!)), Date.parse(primaryTime));
  assert.equal(merged.get(installedGhostStoragePart(ghosts[1]!)), Date.parse(mekaTime));

  const hints = readMergedGhostComposerOrderHints(ghosts, primaryPath, [mekaPath]);
  assert.equal(hints.updatedAtById.get(installedGhostStoragePart(ghosts[0]!)), Date.parse(primaryTime));
  assert.equal(hints.updatedAtById.get(installedGhostStoragePart(ghosts[1]!)), Date.parse(mekaTime));
});
