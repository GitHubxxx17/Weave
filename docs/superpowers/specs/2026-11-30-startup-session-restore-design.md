# 启动恢复上次会话与侧栏只列根会话设计

## 评审结论

来自任务说明：

- 启动时优先恢复上次打开的项目与会话，记录存 localStorage（`weave.studio.lastSession.v1`），用 Zod 校验。
- 记录的会话不存在、已删除或已归档时，回退到第一个项目里最新的根会话。
- 启动时永远不自动选中子任务会话；记录的是子任务会话时，改开它的根会话。
- 侧栏只列根会话，会话计数只算根会话。打开子任务会话时高亮其根会话，面包屑保持"返回父会话"。

自己的取舍：

- **契约：Server 在会话摘要里返回 `taskOrigin`，Studio 过滤。** 备选是 Server 增加 `includeTaskSessions=false` 过滤参数。选前者的原因：Studio 打开子任务会话时仍需要该会话出现在本地项目状态里（`activeSession`、任务面板、只读判断都按 `project.sessions` 查找），服务端过滤会让这些路径多一次单独请求；新增字段是可选的，向后兼容，旧 Studio 忽略它。`SessionDetail.taskOrigin` 沿用同一形状，改为继承自 `SessionSummary`。
- 记录的是"根会话 ID"：打开子任务会话时写入其根会话，下次启动自然落在根会话。
- 归档页、项目页计数、侧栏、"下一个可运行会话"、切换项目时的默认会话都按"未归档且非任务会话"口径。历史页是执行历史，记忆页按记忆来源列会话，不在本次范围内。

## 契约变化

- `GET /projects`、`GET /projects/:projectId/sessions` 的会话摘要新增可选字段 `taskOrigin: { taskId, rootSessionId, parentSessionId }`，仅任务子会话带有。HTTP 契约夹具 `test/fixtures/http-contract/*.json` 已重新生成（子会话摘要带 `taskOrigin`，其余只是 ID 顺序顺延）。
