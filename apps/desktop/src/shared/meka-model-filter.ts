export const MEKA_MODEL_FILTER_READ_IPC = 'meka-model-filter:read-for-session';

/**
 * 进入 Meka 会话时读取的只读过滤名单，按 Cindy 的稳定 provider id 分组。
 *
 * 空数组 = 该供应商这一路没有可用名单（PSB 访问失败、响应为空/非法或全部未选中）；
 * 菜单必须放开该供应商的全部模型。两组都为空时主进程直接返回 `null`。
 */
export type MekaModelFilterSelection = {
  xd: string[];
  'openai-codex': string[];
};
