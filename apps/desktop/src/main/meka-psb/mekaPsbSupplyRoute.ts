import { MEKA_PSB_HOST, MEKA_PSB_TEST_HOST } from '../cindy-brain/mekaPsbHostOverride.js';

export const MEKA_PSB_SUPPLY_KEY_PATH = '/api/meka/sub2api/key';

export function isMekaPsbSupplyKeyUrl(target: URL): boolean {
  const host = target.hostname.replace(/\.$/, '');
  if (host !== MEKA_PSB_HOST && host !== MEKA_PSB_TEST_HOST) return false;
  try {
    return decodeURIComponent(target.pathname).replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase()
      === MEKA_PSB_SUPPLY_KEY_PATH;
  } catch {
    return false;
  }
}
