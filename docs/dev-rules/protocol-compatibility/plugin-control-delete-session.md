# 插件删除任务的控制工具

> 通用规则与 Review 清单见[跨端协议兼容](../protocol-compatibility.md)；本文件记录对应能力的增量协议与旧端降级。

- `control/delete_session` 为增量 Agent 工具，插件通过同一入口调用；本机复用 `patchSessionMetaInDb(status:'deleted')`，
  跨电脑写入与读回见[任务删除回执](remote-task-deletion.md)；无法确认时返回 `REMOTE_RESULT_UNKNOWN`。
