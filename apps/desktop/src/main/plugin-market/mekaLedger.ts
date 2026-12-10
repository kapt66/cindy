import { ownerScopedUserDataPath } from '../appSessionState.js';
import { PluginMarketLedger, type PluginMarketAuthorizationLookup } from './ledger.js';

let mekaLedgerSingleton: PluginMarketLedger | null = null;

export function getMekaLedger(): PluginMarketLedger {
  mekaLedgerSingleton ??= new PluginMarketLedger(() =>
    ownerScopedUserDataPath('plugin-market', 'meka-ledger.v1.json'),
  );
  return mekaLedgerSingleton;
}

export function readMekaMarketInstallation(
  ghostId: string,
  namespace?: string | null,
): PluginMarketAuthorizationLookup {
  return getMekaLedger().lookupInstallationForOidc(ghostId, namespace);
}

export function createMekaLedgerListingLookup(): ReturnType<PluginMarketLedger['createListingLookup']> {
  return getMekaLedger().createListingLookup();
}
