# 编辑历史消息并分叉为新会话（R10-05 PR B）设计

## 评审结论

### 来自任务说明（已定的产品决定）

1. **入口**：根会话里，已完成回合的用户消息底部加“编辑并分叉”。运行中的回合、子任务会话不提供。
2. **行为**：打开编辑框（预填原文本和图片），确认后：在同一项目下新建会话，标题为“<原标题>（分叉）”；把原会话中这条消息之前的历史复制到新会话（重新编号的新事件，原会话不变），新会话记录 `forkedFrom { sessionId, turnId }`；在新会话里用编辑后的内容发起第一轮新执行，模型、推理强度、权限模式沿用原会话；跳转到新会话。
3. **复制什么**：用户和 Agent 消息、工具调用与结果、计划清单、上下文压缩记录。不复制：待审批、队列、进行中的执行、子任务会话本身（父会话里 `agent_spawn` 的结果文本保留）、会话级记忆。本文逐类写清处理方式，并保证复制出的历史在构建上下文、`recall`、投影、撤销本轮这些地方都能正常工作（撤销本轮只对新会话自己的回合生效）。
4. **文件不回退**：编辑框里明确提示“分叉不会恢复文件，项目文件夹保持当前状态”。
5. **Server**：新增 `POST /sessions/:sessionId/fork`（参数：起点 turnId、编辑后的消息），在一个闸门内完成复制和受理；受全局本地准入守卫覆盖；原会话不存在、已删除、起点回合不存在或未完成时给出明确错误码。
6. **不做**：原地改写历史、分叉时回退文件、跨项目分叉、合并两个会话。

### 与代码现状的差异（以代码为准的最小调整）

| 任务说明 | 实际做法 | 原因 |
| - | - | - |
| 复制的事件“重新编号” | 序号（`sequence`）与事件 id 由 Store 重新分配，**复制出的事件保留原事件的时间**（2026-11-30 修订，见本行末）；消息 id、回合 id、步骤 id、工具调用 id 保持原值 | `NewSessionEvent` 不允许调用方指定 `occurredAt`（ADR：调用方不控制持久身份与顺序）。最初的取舍是接受复制出的回合显示分叉时刻、耗时为 0。**修订**：这在界面上不可接受，于是给 Session Store 增加只用于分叉导入的窄接口 `importForkedEvents(sessionId, events)`：只能写入还没有任何事件的会话；调用方给出的 `occurredAt` 必须是合法 ISO 时间、不晚于当前时间、按顺序不递减，否则整批拒绝、什么都不写；未带时间的事件（新会话自己的 `session.created`）用当前时间。内存与 SQLite 两个 Store 都实现，SQLite 在同一事务内检查"会话为空"并写入。`append` 仍不接受时间，分叉后的新回合照常用当前时间；插件拿到的受限 Store 视图不暴露该方法。`planSessionFork` 给每个复制的事件带上原时间；分叉时补发的 `execution.accepted` 若原时间早于已输出的事件，则抬到已输出的最大时间以保证不递减。保持原 id 使压缩覆盖点、`recall`（按 `toolCallId`）和跨事件引用无需改写；所有 id 只在各自会话内唯一 |
| 新会话“第一轮新执行”带原回合的技能 | 只带编辑后的文本与图片，不带原回合的技能、文件引用和上下文附件 | 编辑框预填的只有文本和图片；文件与上下文是按提交时刻捕获的快照，原快照不应悄悄带到新项目状态上，需要时用户在新会话里重新添加 |
| “复制压缩记录” | 复制 `context.compacted`，把 `coveredThroughSequence` 改写为被覆盖消息在新会话里的序号；`context.compaction-failed` 不复制 | 压缩的投影要求“被覆盖消息的序号等于记录里的序号”；失败记录只是诊断信息，投影不使用 |

### 本设计自己做的取舍

| 取舍 | 理由 |
| - | - |
| 复制逻辑是 `@weave/session` 里的一个纯函数 `planSessionFork(events, {sessionId, turnId, title})`，返回新会话的完整首批事件和原回合的请求设置 | 与存储、HTTP 无关，可以直接用真实日志测试；Server 只负责写入与受理 |
| 起点是回合的起始用户消息，复制其 `message.created` 之前的所有事件 | 与“这条消息之前的会话历史”一致；该回合自己的受理事实、技能请求、队列项都在它之后或不属于已开始的回合，自然排除 |
| 复制前先校验：原会话投影有效、起点回合存在且已结束、更早的回合都已结束；复制后再对**复制结果**做一次完整的会话投影、执行队列投影、文件/上下文绑定投影，并要求没有运行中的回合、没有活动或排队的执行 | 复制出的历史必须自己成立；任何不满足都以 `session-fork-history-invalid` 拒绝，而不是写入一个会让后续执行卡住的会话 |
| 执行事实只保留“起点之前已开始回合”的执行：`accepted` 在其 `claimed`（或其用户消息）之前重新放置，已结束的执行保留 `finished`，丢失了 `finished` 的在回合结束后补一条与回合状态一致的 `finished` | 队列投影要求认领的是队首；原日志可能因重排序（重排序事实不复制）而与先入先出不一致。重新放置后复制出的队列始终是“空队列里逐个受理并认领”。补 `finished` 避免崩溃遗留的执行在新会话里永远处于活动状态 |
| 运行中插入（PR A）的消息随其所在回合一起复制，其 `accepted` 放在它的用户消息之前 | 保持“受理先于消息”的绑定规则，文件/上下文快照绑定仍然成立 |
| 不复制：`session.renamed/archived/restored/deleted`、`execution.queue-reordered`、排队取消、`agent.task.*` 与 `agent.tasks.*`、`workspace.file-write*`、`workspace.file-snapshot`、`workspace.undo-*`、插件事件 | 对应任务说明的“不复制”项；文件相关事实不复制意味着“撤销本轮”和“审阅本轮文件”在新会话里对复制来的回合没有可撤销内容，只对新会话自己的回合生效 |
| 新会话 id 由“原会话 id + 客户端 requestId”确定性生成；同一 requestId 重试得到同一个会话与同一次执行，requestId 对应不同回合时返回 `session-fork-conflict` | 响应丢失后的重试不会产生两个分叉；沿用启动执行已有的幂等做法 |
| 复制与首轮受理在同一个按新会话 id 的闸门里完成（`SessionService.fork(..., admit)`），受理被明确拒绝（输入无效、队列满、请求冲突等）时丢弃（软删除）刚创建的会话，受理结果不确定（持久化不确定）时保留，重试同一 requestId 可对账 | “在一个闸门内完成复制和受理”；不留空壳，也不丢失可能已受理的工作 |
| 新会话的首轮设置取自原回合记录的请求设置（`turn.started.request`：Provider、模型、推理强度、权限模式、采样），缺失（旧会话）时返回 `session-fork-settings-unavailable` | 任务说明要求沿用原设置；不猜测默认值，避免用错模型 |
| 原会话已归档时仍允许分叉；已删除、不存在、子任务会话不允许 | 归档只禁止在其中继续对话；分叉是新会话 |
| Studio 的编辑框把 requestId 绑定到“回合 + 文本 + 图片”：网络失败后原样重试复用同一 id，改动内容或被明确拒绝后换新 id | 与 Server 的确定性会话 id 配合，既幂等又不会因为被丢弃的会话而卡住 |
| 编辑框只编辑文本和图片，可移除图片，不能新增 | 与任务说明“预填原文本和图片”一致，保持最小范围 |
| 按钮放在用户消息下方；仅在该回合已结束、会话可写、且不是运行中插入的消息上出现 | 运行中插入的消息不是回合的起点；子任务会话只读 |

## 复制范围（逐类处理）

| 事件 | 处理 |
| - | - |
| `session.created` | 新写一条：标题“<原标题>（分叉）”，`forkedFrom {sessionId, turnId}` |
| `session.renamed/archived/restored/deleted` | 不复制 |
| `message.created`、`turn.started/completed`、`step.started/completed`、`tool-call.created`、`tool-result.created`（含 `update_plan` 的计划） | 原样复制 |
| `skill.content/catalog-applied/requested/failed/applied`、`prompt.section-content/sections-applied` | 原样复制（都属于起点之前的回合） |
| `context.compacted` | 复制，覆盖序号重映射；`context.compaction-failed` 不复制 |
| `execution.accepted/claimed/finished`（起点之前已开始回合的执行及并入它们的插入消息） | 复制，位置按上文规则；其它执行（排队中、未开始、被取消）不复制 |
| `execution.queue-reordered` | 不复制 |
| `agent.task.*`、`agent.tasks.*` | 不复制；父会话里 `agent_spawn` 的工具结果文本是 `tool-result.created`，随历史保留 |
| `workspace.file-write-intent/file-write/file-snapshot/undo-*` | 不复制（不恢复文件，也不让新会话撤销旧回合） |
| 会话级记忆 | 记忆事实不在会话事件里，不属于复制范围；新会话的记忆成员关系按普通新会话建立（`withMemoryMembershipMutation`） |
| 待审批、实时执行状态 | 不是持久事实，自然不复制 |

## 契约变化

### 会话事件（`@weave/session`）

- `session.created` 的 payload 新增可选 `forkedFrom {sessionId, turnId}`；会话投影与 `SessionDetail` 新增 `forkedFrom`。
- 新导出：`planSessionFork`、`SessionForkError`（错误码：`session-fork-turn-not-found`、`session-fork-turn-incomplete`、`session-fork-history-unfinished`、`session-fork-task-session`、`session-fork-settings-unavailable`、`session-fork-history-invalid`）。

### HTTP（`@weave/server`）

`POST /sessions/:sessionId/fork`，请求体（严格，最大 20 MiB）：

```json
{ "requestId": "uuid", "turnId": "…", "message": { "role": "user", "content": [ {"type":"text","text":"…"}, {"type":"image","mediaType":"image/png","data":"…"} ] } }
```

成功返回 `201 { session: SessionDetail, execution: AgentExecutionSnapshot }`。错误：

| 状态 | code | 含义 |
| - | - | - |
| 400 | `execution-invalid-input` | 请求体、消息、查询参数无效 |
| 404 | `session-not-found`、`session-fork-turn-not-found` | 原会话或起点回合不存在 |
| 410 | `session-deleted` | 原会话已删除（或同一 requestId 对应的新会话已被丢弃） |
| 409 | `session-fork-turn-incomplete`、`session-fork-history-unfinished`、`session-fork-task-session`、`session-fork-conflict`、`execution-queue-full`、`execution-request-conflict` | 起点回合或更早的回合未结束、子任务会话、同一 requestId 对应不同回合、受理冲突 |
| 422 | `session-fork-settings-unavailable`、`session-fork-history-invalid` | 旧会话没有记录设置；历史无法复制成有效会话 |
| 503 | `execution-closed`、`execution-admission-uncertain`、`execution-persistence-error`、`session-fork-unavailable` | 服务不可用或持久化不确定（保留新会话，可用同一 requestId 重试） |

路由受全局本地准入守卫覆盖，并另有路径级守卫：伪造 Host/Origin、跨站请求、`text/plain` 被拒。不新增 preload 桥或依赖。

### Studio

不新增 preload 桥。新增编辑框、`forkSession` 客户端和“编辑并分叉”动作；分叉成功后把新会话加入同一项目并打开，第一轮执行由现有的队列观察接管。

## 验证

- `packages/session`：复制范围（排除重命名、文件事实）、新会话投影与 `forkedFrom`、序号重新编号、压缩覆盖点重映射、未结束/未知回合/第一回合、原事件不被修改。
- `packages/runtime`：用真实执行服务产生的日志复制，复制结果可投影、队列为空、新会话可运行首轮且上下文包含压缩摘要与更早的回合、`recall` 能在新会话里取回复制来的工具结果、运行中插入的消息随回合复制、错误码。
- `apps/server`：真实组合下的端到端（复制、首轮执行、原会话不变、同一 requestId 幂等、各错误码、伪造请求被拒）；路由单测（校验、错误映射、拒绝受理时丢弃新会话、不确定时保留）；HTTP 契约夹具新增 `fork.json`。
- `apps/studio`：编辑框预填与提示、同一 requestId 的重试规则、按钮的出现条件、App 内“编辑 → 分叉 → 打开新会话”、契约解析。
