# 插件删除任务的控制工具

> 通用规则与 Review 清单见[跨端协议兼容](../protocol-compatibility.md)；本文件记录对应能力的增量协议与旧端降级。

- `control/delete_session` 为增量 Agent 工具，插件通过同一入口调用；本机复用 `patchSessionMetaInDb(status:'deleted')`，
  跨电脑沿用 `local-db:sessions:patch-meta` 写入。结果不明且原授权仍有效时，对同一设备和任务
  读回一次 `local-db:sessions:delete-status:v1`。只有 ID 匹配的 `status:'deleted'` 回执能确认。
  旧端缺少读回通道或结果仍无法确认时返回 `REMOTE_RESULT_UNKNOWN`，不重发删除。实现见
  [跨电脑删除回执](../../../packages/device-link/src/sessionDeletion.ts)。
