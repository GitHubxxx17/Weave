# 历史页与搜索不重复列出分叉复制的内容

## 评审结论

来自任务说明：

- 历史页（`GET /executions`）只列每个会话自己发起的执行；分叉时复制过来的执行不列，它们仍在分叉会话的对话里显示。
- 先确认复制的执行能否区分；不能区分就在分叉导入时给复制的 `execution.accepted` 加只追加的标记字段。
- 会话内容搜索（`GET /search/sessions`）不要因为分叉返回两条相同的命中。在"副本标记分叉副本"和"只返回源会话"中二选一并写进设计。

自己的取舍：

- 复制的执行此前无法区分：分叉保留原 `executionId` 与 `turnId`，副本里没有标记。所以新增标记 `forkCopy: true`，只在 `planSessionFork` 复制 `execution.accepted` 时写入，旧事件没有该字段，含义不变。
- 已有的旧分叉没有标记。历史服务对它们做兜底判断：分叉会话（`forkedFrom`）里某条执行的 `turnId` 同时存在于仍未删除的源会话中，就视为复制。源会话已删除时无法判断，旧数据保持原样列出，不丢记录。
- 带标记的复制始终不列，即使源会话之后被删除（会话删除后其历史本就不再显示）。
- 搜索选"只返回源会话"：分叉副本里与源会话 `messageId` 相同的消息不产生命中，分叉会话只返回自己新写的消息和标题。选它而不是"标记分叉副本"，是因为这样不需要改 Studio 的搜索结果展示和协议。源会话已删除或不可读时，分叉里的命中照常返回。
- 不改 Studio：历史页和搜索结果的数据结构没有变化。

## 契约变化

- `execution.accepted` 事件载荷新增可选 `forkCopy: true`（只追加，旧事件兼容）。
- `ExecutionAcceptance`（`@weave/session` 的历史读取接口）新增可选 `forkCopy`；SQLite Store 用 `json_extract(payload_json,'$.forkCopy')` 读取，内存 Store 从事件派生。
- `GET /executions`、`GET /search/sessions` 的响应结构不变，只是少了重复的行和命中。
