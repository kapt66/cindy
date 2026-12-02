import { MEKA_PSB_HOST, MEKA_PSB_TEST_HOST } from '../cindy-brain/mekaPsbHostOverride.js';

export const MEKA_PSB_SUPPLY_KEY_PATH = '/api/meka/sub2api/key';

export function isMekaPsbSupplyKeyUrl(target: URL): boolean {
  const host = target.hostname.replace(/\.$/, '');
  if (host !== MEKA_PSB_HOST && host !== MEKA_PSB_TEST_HOST) return false;
  try {
    return decodeURIComponent(target.pathname).replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase()
      === MEKA_PSB_SUPPLY_KEY_PATH;
  } catch {
    // 畸形百分号编码解不出来就没法证明目标不是领钥端点：按「可能是领钥端点」拦截
    // (fail-closed)。放行等于让插件用畸形编码把请求送到 PSB 而未经过端点隔离。
    return true;
  }
}
