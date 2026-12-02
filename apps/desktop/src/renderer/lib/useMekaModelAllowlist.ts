import { useCallback, useEffect, useState } from 'react';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import type { MekaModelFilterSelection } from '../../shared/meka-model-filter';

const mekaReads = new WeakMap<DataOwnerGeneration, Promise<MekaModelFilterSelection | null>>();

/**
 * 最近一次成功读取的名单，按 dataOwnerId 保留（含 null）。
 *
 * 名单是账号/组织级数据，与 session / 项目 / 角色 / 工作目录无关。session ↔ draft
 * 跨路由会重挂载 hook；只存组件 state 时新实例首帧没有名单，菜单会在读取返回前
 * 短暂放开全部模型，违反 docs/dev-rules/meka-model-filter.md「同一账号换
 * session/项目/角色先沿用上次成功名单」。按账号 key 保存后同账号重挂载可直接
 * 回放，账号切换天然隔离（不同 key，不会串用），无需额外清空。
 */
const mekaSelections = new Map<string | null, MekaModelFilterSelection | null>();

function readMekaAllowlist(owner: DataOwnerGeneration): Promise<MekaModelFilterSelection | null> {
  const pending = mekaReads.get(owner);
  if (pending) return pending;
  const request = Promise.resolve()
    .then(() =>
      isDataOwnerGenerationCurrent(owner)
        ? (window.electronAPI?.mekaModelFilters?.readForSession() ?? null)
        : null,
    )
    .catch(() => null)
    .finally(() => {
      if (mekaReads.get(owner) === request) mekaReads.delete(owner);
    });
  mekaReads.set(owner, request);
  return request;
}

export type MekaModelAllowlistState = {
  selection: MekaModelFilterSelection | null;
  /** 打开模型菜单时重新读取一次 PSB 名单；范围/账号未变时保留旧值直到新结果到达。 */
  refresh: () => void;
};

export function useMekaModelAllowlist(scope: string | null): MekaModelAllowlistState {
  const owner = getDataOwnerGeneration();
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [loaded, setLoaded] = useState<
    { owner: DataOwnerGeneration; selection: MekaModelFilterSelection | null } | undefined
  >(() => {
    // 同账号重挂载（session ↔ draft 等跨路由）：首帧先回放上次成功名单，
    // 不等到这次读取返回才过滤。账号切换后 key 不同，不会命中旧账号缓存。
    if (!mekaSelections.has(owner.dataOwnerId)) return undefined;
    return { owner, selection: mekaSelections.get(owner.dataOwnerId) ?? null };
  });
  useEffect(() => {
    if (!scope) return;
    void readMekaAllowlist(owner).then((selection) => {
      // 迟到回包：账号代次已变就丢弃，既不写缓存也不覆盖当前账号的展示。
      if (!isDataOwnerGenerationCurrent(owner)) return;
      mekaSelections.set(owner.dataOwnerId, selection);
      setLoaded({ owner, selection });
    });
  }, [scope, owner, refreshNonce]);
  const refresh = useCallback(() => {
    if (scope) setRefreshNonce((nonce) => nonce + 1);
  }, [scope]);
  // 名单是账号/组织级数据，与 session / project / role / 工作目录无关：
  // 同一账号换范围时先沿用旧值，避免菜单在读取返回前短暂放开全部模型。
  // 账号变化（dataOwnerId 不同）才清空；generation bump 期间也保留旧值。
  const sameOwner = loaded !== undefined && loaded.owner.dataOwnerId === owner.dataOwnerId;
  return {
    selection: scope && sameOwner && loaded ? loaded.selection : null,
    refresh,
  };
}

/** 名单缓存是模块级状态：测试之间必须清空，避免上一条用例的账号名单被回放。 */
export const __testing = {
  reset(): void {
    mekaSelections.clear();
  },
};
