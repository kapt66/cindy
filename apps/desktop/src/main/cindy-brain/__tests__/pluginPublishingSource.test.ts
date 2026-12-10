import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PluginInstanceRecord, PluginInstanceReceiptFact } from '../pluginInstanceRegistry';
import type { PluginMarketAuthorizationLookup, PluginMarketInstallationRecord } from '../../plugin-market/ledger';
import { projectPluginPublishingSource, projectPluginDefaultSidebarPlacement, projectPluginOrganizationAdopted } from '../pluginPublishingSource';

const record: PluginInstanceRecord = { instanceKey: '_root__example', contentRelId: '_ns/_root/example',
  ghostId: 'example', namespace: null, namespaceState: 'confirmed', source: 'manual', pluginId: null,
  receiptRevision: 'revision', packageSha256: 'a'.repeat(64), active: true };
const receipt: PluginInstanceReceiptFact = { ghostId: 'example', hasNamespace: true, namespace: null,
  revision: 'revision', packageSha256: 'a'.repeat(64) };
const market: PluginMarketInstallationRecord = { pluginId: 'public-id', ghostId: 'example', namespace: null,
  releaseId: 'release', version: '1.0.0', sha256: 'a'.repeat(64), scope: 'public', organizationId: null,
  source: 'market', installed: true, updatedAt: '2026-10-20T00:00:00.000Z' };
const mekaMarket: PluginMarketInstallationRecord = { ...market, pluginId: 'meka-public-id' };

const mekaLedger = (lookup: PluginMarketAuthorizationLookup) => () => lookup;

describe('publishing provenance does not grant authorship', () => {
  it('permits a verified local package path but refuses unreadable evidence and legacy guesses', () => {
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' })).toEqual({ kind: 'local', source: 'manual' });
    expect(projectPluginPublishingSource(record, undefined, { kind: 'absent' }).kind).toBe('unavailable');
    expect(projectPluginPublishingSource(record, receipt, { kind: 'invalid' }).kind).toBe('unavailable');
    expect(projectPluginPublishingSource({ ...record, source: 'legacy' }, receipt, { kind: 'absent' }).kind).toBe('unavailable');
    expect(projectPluginPublishingSource(record, { ...receipt, revision: 'replacement' }, { kind: 'absent' }).kind).toBe('unavailable');
  });
  it.each(['git-market', 'local-market'] as const)('does not turn %s installation into first publication', source => {
    expect(projectPluginPublishingSource(record, receipt, { kind: 'found', record: { ...market, source } }).kind).toBe('unavailable');
  });
  it('requires the exact public market identity and approved bytes, independently of publishing ACL', () => {
    const installed = { ...record, source: 'market' as const, pluginId: market.pluginId };
    expect(projectPluginPublishingSource(installed, receipt, { kind: 'found', record: market })).toEqual({ kind: 'public-market', pluginId: market.pluginId });
    expect(projectPluginPublishingSource({ ...installed, pluginId: 'other' }, receipt, { kind: 'found', record: market }).kind).toBe('unavailable');
    expect(projectPluginPublishingSource(installed, receipt, { kind: 'absent' }).kind).toBe('unavailable');
    expect(projectPluginPublishingSource(installed, receipt, { kind: 'found', record: { ...market, scope: 'personal' } }).kind).toBe('unavailable');
  });
});


it('projects local authoring identity without treating it as an enterprise or a market source', () => {
  const local = { ...record, namespace: 'local', instanceKey: '_ns__local__example', contentRelId: '_ns/local/example' };
  expect(projectPluginPublishingSource(local, { ...receipt, namespace: 'local' }, { kind: 'absent' }))
    .toEqual({ kind: 'local', source: 'manual' });
  expect(projectPluginPublishingSource(local, receipt, { kind: 'absent' }).kind).toBe('unavailable');
});

it('projects display source from the current receipt and exact installation ledger', async () => {
  const { projectPluginInstallationSource: project } = await import('../pluginPublishingSource');
  const installed = { ...record, source: 'market' as const, pluginId: market.pluginId };
  expect(project(installed, receipt, { kind: 'found', record: market })).toEqual({ kind: 'market' });
  expect(project(record, receipt, { kind: 'found', record: market })).toEqual({ kind: 'local' });
  expect(project(installed, { ...receipt, revision: 'old' }, { kind: 'found', record: market })).toEqual({ kind: 'unknown' });
  expect(project(installed, receipt, { kind: 'invalid' })).toEqual({ kind: 'unknown' });
  for (const source of ['git-market', 'local-market'] as const) {
    expect(project(installed, receipt, { kind: 'found', record: { ...market, source, sourceKey: 'local:fixture' } })).toEqual({ kind: 'third-party' });
  }
  const org = { ...installed, namespace: 'acme' };
  const orgReceipt = { ...receipt, namespace: 'acme' };
  const orgMarket = { ...market, namespace: 'acme', scope: 'organization' as const, organizationId: 'acme-id' };
  expect(project(org, orgReceipt, { kind: 'found', record: orgMarket })).toEqual({ kind: 'organization', namespace: 'acme' });
  expect(project(org, { ...orgReceipt, installOrigin: 'manual' }, { kind: 'found', record: orgMarket })).toEqual({ kind: 'local' });
  expect(project({ ...record, source: 'legacy' }, receipt, { kind: 'absent' })).toEqual({ kind: 'unknown' });
});

describe('Meka 渠道账本参与发布来源判定', () => {
  it('Cindy 账本无记录、Meka 账本有匹配的已安装记录 → 市场安装，不是 local、不是 unavailable', () => {
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' },
      mekaLedger({ kind: 'found', record: mekaMarket })))
      .toEqual({ kind: 'public-market', pluginId: 'meka-public-id', channel: 'meka' });
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' },
      mekaLedger({ kind: 'found', record: { ...mekaMarket, scope: 'personal', organizationId: 'user-1' } })))
      .toEqual({ kind: 'public-market', pluginId: 'meka-public-id', channel: 'meka' });
  });

  it('Meka 账本 invalid 或读取抛错都 fail-closed 成 unavailable，不退回 local', () => {
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' },
      mekaLedger({ kind: 'invalid' }))).toEqual({ kind: 'unavailable' });
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' },
      () => { throw new Error('meka ledger unreadable'); })).toEqual({ kind: 'unavailable' });
    expect(projectPluginPublishingSource(record, receipt, { kind: 'invalid' },
      mekaLedger({ kind: 'found', record: mekaMarket }))).toEqual({ kind: 'unavailable' });
  });

  it('两边都无记录时 manual 仍是本地安装语义', () => {
    expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' }, mekaLedger({ kind: 'absent' })))
      .toEqual({ kind: 'local', source: 'manual' });
  });

  it('Meka 记录对不上这次已批准安装时既不当市场安装也不退回 local', () => {
    const mismatches: PluginMarketInstallationRecord[] = [
      { ...mekaMarket, installed: false },
      { ...mekaMarket, sha256: 'b'.repeat(64) },
      { ...mekaMarket, ghostId: 'another-ghost' },
      { ...mekaMarket, source: 'git-market' },
      { ...mekaMarket, scope: 'organization', organizationId: 'org-1' },
      { ...mekaMarket, namespace: 'acme' },
    ];
    for (const mismatch of mismatches) {
      expect(projectPluginPublishingSource(record, receipt, { kind: 'absent' },
        mekaLedger({ kind: 'found', record: mismatch })).kind).toBe('unavailable');
    }
    expect(projectPluginPublishingSource({ ...record, source: 'agent-forge' }, receipt, { kind: 'absent' },
      mekaLedger({ kind: 'found', record: mekaMarket }))).toEqual({ kind: 'local', source: 'agent-forge' });
    expect(projectPluginPublishingSource({ ...record, namespace: 'local' }, { ...receipt, namespace: 'local' },
      { kind: 'absent' }, mekaLedger({ kind: 'found', record: mekaMarket })))
      .toEqual({ kind: 'local', source: 'manual' });
  });

  it('Cindy 账本已有记录时不读 Meka 账本（两渠道优先级）', () => {
    let reads = 0;
    const source = projectPluginPublishingSource({ ...record, source: 'market', pluginId: market.pluginId },
      receipt, { kind: 'found', record: market },
      () => { reads += 1; return { kind: 'found', record: mekaMarket }; });
    expect(source).toEqual({ kind: 'public-market', pluginId: market.pluginId });
    expect(reads).toBe(0);
  });
});

describe('生产接线把 Meka 渠道账本接进两处来源投影', () => {
  it('sourcesForInstance 与 prepareListingSources 都注入 Meka 账本事实', () => {
    const source = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    expect(source).toContain('readMekaMarketInstallation(record.ghostId, record.namespace)');
    expect(source).toContain('createMekaLedgerListingLookup()');
  });
});

it('defaults only verified, subscribed organization installations to the top level', () => {
  const org = { ...record, source: 'market' as const, namespace: 'acme', pluginId: market.pluginId };
  const fact = { ...receipt, namespace: 'acme' };
  const row = { ...market, namespace: 'acme', scope: 'organization' as const, organizationId: 'org', defaultInstall: true };
  const project = (r: PluginInstanceRecord = org, f: PluginInstanceReceiptFact = fact, m: PluginMarketInstallationRecord = row, suppressed = false) =>
    projectPluginDefaultSidebarPlacement(r, f, { kind: 'found', record: m }, () => suppressed);
  expect(project()).toBe('top');
  expect(project(org, fact, row, true)).toBeUndefined();
  expect(project(org, fact, { ...row, defaultInstall: false })).toBeUndefined();
  expect(project({ ...org, active: false })).toBeUndefined();
  expect(project({ ...org, source: 'manual' })).toBeUndefined();
  expect(project(org, { ...fact, packageSha256: 'other' })).toBeUndefined();
  expect(project(org, fact, { ...row, source: 'local-market' })).toBeUndefined();
  expect(projectPluginDefaultSidebarPlacement({ ...org, namespace: null }, receipt,
    { kind: 'found', record: { ...market, defaultInstall: true } }, () => false)).toBeUndefined();
});

it('marks only a verified public market installation that the ledger records as added by the organization', () => {
  const installed = { ...record, source: 'market' as const, pluginId: market.pluginId };
  const adopted = { ...market, organizationAdopted: true as const };
  const project = (r: PluginInstanceRecord = installed, f: PluginInstanceReceiptFact = receipt, m: PluginMarketInstallationRecord = adopted) =>
    projectPluginOrganizationAdopted(r, f, { kind: 'found', record: m });
  expect(project()).toBe(true);
  expect(project(installed, receipt, market)).toBeUndefined();
  expect(project(record)).toBeUndefined();
  expect(project(installed, { ...receipt, packageSha256: 'b'.repeat(64) })).toBeUndefined();
  expect(project({ ...installed, pluginId: 'other' })).toBeUndefined();
  expect(project(installed, receipt, { ...adopted, source: 'local-market' })).toBeUndefined();
  expect(projectPluginOrganizationAdopted(installed, receipt, { kind: 'absent' })).toBeUndefined();
  expect(projectPluginOrganizationAdopted(installed, receipt, { kind: 'invalid' })).toBeUndefined();
  const organization = { ...installed, namespace: 'acme' };
  expect(project(organization, { ...receipt, namespace: 'acme' },
    { ...adopted, namespace: 'acme', scope: 'organization', organizationId: 'org' })).toBeUndefined();
  expect(projectPluginDefaultSidebarPlacement(installed, receipt,
    { kind: 'found', record: { ...adopted, defaultInstall: true } }, () => false)).toBeUndefined();
});
