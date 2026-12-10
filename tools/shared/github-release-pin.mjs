import { normalizeExpectedSha256 } from './verify-sha256.mjs';

const APPROVED_ASSET_HOST = 'github.com';

export function isGitHubRateLimitError(error) {
  const status = Number(error?.status);
  if (status === 429) return true;
  if (status !== 403) return false;
  const signal = `${error?.statusText ?? ''} ${error?.message ?? ''}`;
  return /rate limit|secondary rate|abuse detection|api rate limit exceeded/i.test(signal);
}

/**
 * 从已复核的 pin 构造 release 资产描述符（与 GitHub API 的 asset 字段同形，供下载函数复用）。
 * 任何字段缺失/非法都抛错（fail closed）——降级路径同样不能放宽信任边界。
 *
 * @param {object} pin `tools/<kind>/latest.json` 解析结果
 * @param {string} platformKey 如 `win32-x64`
 * @param {{ assetName: string, label?: string, expectedTarget?: string, expectedEntrypoint?: string }} options
 */
export function pinnedAssetDescriptor(pin, platformKey, options) {
  const { assetName, label = assetName, expectedTarget, expectedEntrypoint } = options;
  const asset = pin?.runtimeAssets?.[platformKey];
  const fail = (detail) => {
    throw new Error(`Pinned ${label} asset metadata is ${detail} for ${platformKey}`);
  };
  if (!asset) fail('missing');
  const sha256 = normalizeExpectedSha256(asset.sha256);
  const size = Number(asset.size);
  if (!sha256) fail('missing a valid sha256');
  if (!Number.isFinite(size) || size <= 0) fail('missing a valid size');
  if (typeof asset.url !== 'string' || asset.url.length === 0) fail('missing a download URL');
  let url;
  try {
    url = new URL(asset.url);
  } catch {
    fail(`not a valid URL (${asset.url})`);
  }
  if (url.protocol !== 'https:' || url.host !== APPROVED_ASSET_HOST) {
    throw new Error(`Pinned ${label} asset URL is not an approved ${APPROVED_ASSET_HOST} release asset: ${asset.url}`);
  }
  if (expectedTarget !== undefined && asset.target !== expectedTarget) {
    throw new Error(`Pinned ${label} target metadata does not match for ${platformKey}: ${asset.target} !== ${expectedTarget}`);
  }
  if (expectedEntrypoint !== undefined && asset.entrypoint !== expectedEntrypoint) {
    throw new Error(`Pinned ${label} entrypoint metadata does not match for ${platformKey}: ${asset.entrypoint} !== ${expectedEntrypoint}`);
  }
  return {
    name: assetName,
    browser_download_url: asset.url,
    digest: `sha256:${sha256}`,
    size,
  };
}

/**
 * 取"本次安装要用的 release 元数据"：优先上游 API 并做 pin 交叉校验；仅在上游限流时降级为
 * pin 直链（sha256 仍由下载阶段强制校验）。
 *
 * @param {object} options
 * @param {() => Promise<object>} options.fetchLiveMeta 取上游 release 元数据
 * @param {(meta: object) => void} options.assertPinned 用 pin 交叉校验上游元数据（不一致即抛）
 * @param {() => object} options.pinnedMeta 由 pin 构造元数据（缺字段即抛 = fail closed）
 * @param {(message: string) => void} [options.warn]
 * @returns {Promise<{ meta: object, pinOnly: boolean }>}
 */
export async function resolveInstallReleaseMeta({ fetchLiveMeta, assertPinned, pinnedMeta, warn = (message) => console.warn(message) }) {
  try {
    const meta = await fetchLiveMeta();
    assertPinned(meta);
    return { meta, pinOnly: false };
  } catch (error) {
    if (!isGitHubRateLimitError(error)) throw error;
    warn(
      `  WARN: GitHub API rate limit hit (${error.message}); installing from the reviewed pin instead ` +
        '(the pinned sha256 is still enforced).',
    );
    return { meta: pinnedMeta(), pinOnly: true };
  }
}
