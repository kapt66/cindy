import { isPluginPendingUpdate, type PluginPendingUpdate } from '../../../../shared/pluginMarket';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

/**
 * 「打开 Meka 助理会话时先问要不要更新插件」的只读检查。
 *
 * 主进程只对账本里已装的插件走批量 resolve（`meka-plugin-market:pending-updates`），
 * 不读全量目录。这里再按 owner 做 60 秒缓存并合并并发调用：用户在多个 Meka 会话之间
 * 连续切换时，同一个 owner 最多每分钟一次市场读取，不叠加请求。
 *
 * 已装插件集合一变（安装、更新、启停）立即作废缓存与在途结果：用户刚在插件页更新完
 * 再回到会话时，不能拿更新前的旧答案再问一遍。
 *
 * 失败必须 fail-open：市场不可达只意味着这次不提示，不能拦住用户打开会话。
 */
const MEKA_PLUGIN_UPDATE_CHECK_TTL_MS = 60_000;
const MAX_PROMPTED_NAMES = 3;

interface PendingUpdateCache {
  ownerKey: string;
  at: number;
  items: PluginPendingUpdate[];
}

interface PendingUpdateFlight {
  ownerKey: string;
  promise: Promise<PluginPendingUpdate[]>;
}

let cache: PendingUpdateCache | null = null;
let flight: PendingUpdateFlight | null = null;
/** 已装插件变化时递增；在途读取跨过变化就丢弃结果，不写回缓存。 */
let epoch = 0;
let unsubscribeGhostChanges: (() => void) | null = null;
let ghostChangeWatchBound = false;

function currentOwnerKey(): string {
  const owner = getDataOwnerGeneration();
  return `${owner.dataOwnerId ?? ''}:${owner.generation}`;
}

/** 丢弃当前答案与在途结果；下一次读取必须重新问市场。 */
export function invalidateMekaPluginPendingUpdates(): void {
  epoch += 1;
  cache = null;
  flight = null;
}

/** 订阅一次已装插件广播；安装/更新后立刻丢掉旧答案。 */
function watchInstalledGhostChanges(): void {
  if (ghostChangeWatchBound) return;
  const onChanged = window.electronAPI?.ghosts?.onChanged;
  if (typeof onChanged !== 'function') return;
  ghostChangeWatchBound = true;
  unsubscribeGhostChanges = onChanged(invalidateMekaPluginPendingUpdates);
}

export function readMekaPluginPendingUpdates(): Promise<PluginPendingUpdate[]> {
  watchInstalledGhostChanges();
  const ownerKey = currentOwnerKey();
  if (cache?.ownerKey === ownerKey && Date.now() - cache.at < MEKA_PLUGIN_UPDATE_CHECK_TTL_MS) {
    return Promise.resolve(cache.items);
  }
  if (flight?.ownerKey === ownerKey) return flight.promise;

  const read = window.electronAPI?.mekaPluginMarket?.pendingUpdates;
  if (typeof read !== 'function') return Promise.resolve([]);
  const owner = getDataOwnerGeneration();
  const startEpoch = epoch;
  const pending: PendingUpdateFlight = { ownerKey, promise: Promise.resolve([]) };
  pending.promise = read()
    .then((value) => {
      // 只接受本进程自己的 IPC 形状；账号或已装插件在请求期间变化则丢弃旧结果。
      if (startEpoch !== epoch) return [];
      const items = Array.isArray(value) ? value.filter(isPluginPendingUpdate) : [];
      if (!isDataOwnerGenerationCurrent(owner)) return [];
      cache = { ownerKey, at: Date.now(), items };
      return items;
    })
    .catch(() => {
      // 短时缓存空结果，避免市场断开时每切换一次会话都重试。
      if (startEpoch === epoch && isDataOwnerGenerationCurrent(owner)) {
        cache = { ownerKey, at: Date.now(), items: [] };
      }
      return [];
    })
    .finally(() => {
      if (flight === pending) flight = null;
    });
  flight = pending;
  return pending.promise;
}

/** 弹窗正文里的插件清单：最多展示三个，其余让用户到插件页查看。 */
export function mekaPluginUpdateNames(items: readonly PluginPendingUpdate[]): string {
  const shown = items
    .slice(0, MAX_PROMPTED_NAMES)
    .map((item) => `${item.name} v${item.version}`)
    .join(' · ');
  return items.length > MAX_PROMPTED_NAMES ? `${shown} …` : shown;
}

export function resetMekaPluginPendingUpdatesForTest(): void {
  unsubscribeGhostChanges?.();
  unsubscribeGhostChanges = null;
  ghostChangeWatchBound = false;
  cache = null;
  flight = null;
  epoch += 1;
}
