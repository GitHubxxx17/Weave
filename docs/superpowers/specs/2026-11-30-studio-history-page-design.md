# 历史页：跨项目执行记录时间线设计

日期：2026-11-30
状态：实现中（PR `feat/studio-history-page`）

## 评审结论

### 来自任务说明（已定产品决定）

1. 内容：跨项目、跨会话的执行记录时间线，最新在前，按天分组。每条显示时间、项目、会话标题、
   用户消息摘要（前 80 字）、状态（完成/失败/已停止/步数上限/运行中/排队中）、耗时、模型、token
   用量、工具调用次数与失败数。子任务的执行归在父执行下面，可展开。
2. 筛选：项目、状态、时间范围（今天/7 天/30 天/全部）。游标分页，每页 50 条，滚动到底加载更多。
3. 跳转：点击一条打开对应会话并滚动到那一轮。已删除会话的执行不显示；已归档会话的执行显示并标
   “已归档”。
4. Server：新增 `GET /executions?cursor&limit&projectId&status&since`，只返回摘要字段，不返回完整
   事件。实现必须有界，不能每次扫描全部会话的全部事件。需要新增索引时使用 #43 的迁移框架
   （`PRAGMA user_version`），迁移非破坏、可重复执行。
5. 观察 S10：新接口不得走 `GET /projects` 那样的全量投影读取。

### 实现中的取舍

| 决定                                                             | 理由                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已归档会话的执行：点击后进入“归档”页并提示先恢复，不在归档页内预览 | 归档页目前没有会话查看器，运行/渲染路径都要求会话可运行；为一次跳转新增只读会话视图超出本任务范围。执行行仍显示“已归档”标记，点击后通知“该会话已归档，请先恢复再查看”，并切换到归档页。                  |
| 不新增派生表，只在 `session_events` 上加两个索引                 | 执行记录的事实已经在只追加的事件里（`execution.accepted/claimed/finished`）。派生表需要写入路径同步与回填，而索引由 SQLite 维护，迁移只是 `CREATE INDEX IF NOT EXISTS`，天然非破坏、可重复。           |
| 状态过滤与项目过滤在服务端按页扫描后过滤，带扫描预算              | `execution.accepted` 事件按时间倒序用索引逐批取；状态来自 `execution.finished`（用 `(session_id, type, sequence)` 索引单会话查询）。每次请求最多检查 `maxScan = 1000` 条受理事件，用完仍未凑满一页就返回当前游标，客户端继续加载。因此单次请求的开销与会话总量、事件总量无关。 |
| 只读取受理事件的摘要列，不取 payload                             | `execution.accepted` 的 `input` 可能带 base64 图片（上限 20 MiB）。SQL 里用 `json_extract`/`json_each` 只取 provider、model 与文本摘要，不把图片带进 Node。                                           |
| 子任务不作为独立行                                               | 子会话的受理事件在扫描时通过会话投影的 `agentTasks.origin` 识别并跳过；父执行行用父会话投影的 `agentTasks.tasks` 里 `parentTurnId` 等于该执行 `turnId` 的任务生成 `children`，每个子任务再读自己会话的投影与生命周期事实。 |
| 耗时、模型、token、工具次数来自会话投影缓存                       | 复用 #43 的 `SessionProjectionCache`；一页最多 50 个会话，缓存按 LRU 保留。耗时 = 该 turn 的 `completedAt - startedAt`；运行中无耗时。                                                                  |

## 契约变化

### HTTP

`GET /executions`，查询参数全部可选：

| 参数        | 说明                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------- |
| `cursor`    | 上一页返回的不透明游标（base64url 编码的 `occurredAt` + `eventId`）                       |
| `limit`     | 1–100，默认 50                                                                            |
| `projectId` | 只看某个项目；项目不存在返回 404                                                          |
| `status`    | `completed` `failed` `stopped` `step-limit` `running` `queued`                            |
| `since`     | ISO 时间，只返回受理时间不早于它的执行                                                    |

响应：

```json
{
  "items": [
    {
      "executionId": "…", "sessionId": "…", "turnId": "…", "userMessageId": "…",
      "projectId": "…", "projectName": "…", "sessionTitle": "…", "sessionArchived": false,
      "createdAt": "ISO", "preview": "前 80 字", "status": "completed",
      "durationMs": 1234, "provider": "…", "model": "…",
      "usage": { "inputTokens": 1, "outputTokens": 2, "totalTokens": 3 },
      "toolCalls": 2, "failedToolCalls": 0,
      "children": [ { "…同上，另有 taskId、title，没有 children": true } ]
    }
  ],
  "nextCursor": "…" 
}
```

`nextCursor` 缺省表示已到末尾。`GET` 请求经全局本地准入守卫（`local-request-guard.ts`）检查 Host 与 Origin；
伪造的 Host/Origin 返回 403。无写接口、无新增 preload 桥。

错误：`400 execution-history-invalid-query`，`404 workspace-project-not-found`，`503 execution-history-unavailable`
（Session Store 不提供历史读取能力，例如旧的自定义 Store）。

### Session 包

`SessionEventStore` 新增可选成员 `executionHistory?: SessionExecutionHistoryReader`：

- `listExecutionAcceptances({ before?, since?, limit })`：按 `(occurred_at, event_id)` 倒序读取受理事件摘要；
- `readExecutionLifecycle(sessionId, afterSequence)`：读取单个会话的 `execution.claimed` 与 `execution.finished` 事实。

SQLite Store 与内存 Store 都实现；`observeTurns` 包装 Store 时转发该成员。

### SQLite 迁移（`user_version` 1 → 2）

迁移 1 只创建两个索引，不触碰任何行：

```sql
CREATE INDEX IF NOT EXISTS session_events_type_time ON session_events (type, occurred_at, event_id);
CREATE INDEX IF NOT EXISTS session_events_session_type ON session_events (session_id, type, sequence);
```

升级测试用一份由旧版本（`user_version = 1`、无这两个索引、含事件行）创建的数据库，验证升级后事件原样保留、
索引存在、重复打开不报错。

## 状态判定

| 条件                                                                | 状态         |
| ------------------------------------------------------------------- | ------------ |
| `execution.finished` 的 `status = completed`，且 `reason` 或 turn 的 `reason` 为 `agent-step-limit` | `step-limit` |
| `completed`                                                         | `completed`  |
| `failed`                                                            | `failed`     |
| `cancelled`、`interrupted`                                          | `stopped`    |
| 未结束，`dispatch = queued` 且没有 `execution.claimed`              | `queued`     |
| 未结束，其余                                                        | `running`    |

## Studio

- `features/history/`：`history-api.ts`（Zod 校验响应）、`use-execution-history.ts`（筛选、游标分页、竞态保护）。
- `app/history-view.tsx`：按天分组的时间线、筛选栏、加载更多（`IntersectionObserver` 触底加载，同时保留“加载更多”按钮兜底）。
- 跳转：`App.tsx` 里新增 `openHistoryExecution`，参照 `openAgentTask`：读取会话详情、激活会话、设置
  `durable-message` 目标（`turnId` + `userMessageId`），由现有 `usePendingConversationReveal` 滚动到那一轮。
- 样式只使用 `app.css` `:root` 的颜色变量，新增状态徽标使用已有的 `--ok/--danger/...` 变量（实现时以文件为准）。

## 测试

- `packages/session`：迁移升级、索引存在、`listExecutionAcceptances` 分页与 `since`、不取图片载荷、`readExecutionLifecycle`。
- `apps/server`：接口分页、筛选、子任务归组、已删除/已归档、状态判定、扫描预算、守卫（伪造 Host/Origin）。
- `apps/studio`：历史页各状态、筛选、分页、跳转（已归档提示）、`HTTP 契约测试`。

## 不做

历史页导出、全文搜索（PR B）、工具结果检索。
