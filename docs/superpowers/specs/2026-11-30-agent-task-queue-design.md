# 子任务排队设计

日期：2026-11-30。状态：实施中。分支 `feat/agent-task-queue`。后续 PR（`feat/agent-auto-delegation`）让主 Agent 按任务复杂度自行派发子任务，本 PR 先解决"超出并发上限时直接拒绝"。

## 评审结论

来自任务说明（已定的产品决定，照抄）：

1. 每个根会话**同时运行**的子任务仍最多 4 个。超出时不再返回 `agent-task-capacity`，而是受理为 `queued`，有空位时按受理顺序（FIFO）启动。
2. 每个父回合累计受理上限 16 不变，排队的任务计入。超出 16 仍返回 `agent-task-capacity`。进程上限 16 只限制**同时运行**的数量，排队的不计入。
3. 排队和启动都用只追加事件表达；投影与任务视图新增状态 `queued` 和可选 `queuePosition`（从 1 开始）。
4. 10 分钟截止时间从**开始运行**算起，不含排队时间。
5. `agent_cancel`、父回合停止、"停止全部"都能取消排队中的任务（变为 `cancelled`）。
6. 重启后排队中的任务标为 `interrupted`，沿用现有"不静默重放"的恢复语义。
7. `agent_spawn`、`agent_status`、`agent_wait` 的结果带 `queued` 状态与 `queuePosition`；`agent_wait` 等待排队任务时照常有界等待。`agent_spawn` 描述写明"超出 4 个会排队"。
8. Studio 只做最小适配：状态 schema 加 `queuePosition`，任务面板显示"排队中（第 N 位）"。卡片和右侧面板由 R11-02 负责。

本设计自己的取舍：

- **事件：给受理事件加标记，并新增 `agent.task.started`（两者都要）**。受理事件的 `agent.task.accepted` 载荷新增可选字段 `queued: true`，表示"受理时没有空位"。有空位后追加新事件 `agent.task.started { version, taskId }`。只用"受理加状态"无法表达"何时开始"，截止时间和审计都需要这个时刻；只用"新增事件"则受理时要先判断后写入两条事件，崩溃会留下歧义。两者组合下投影的 `queued` 等于"受理带 `queued` 且没有 `started`"，不需要额外写入。旧事件没有 `queued`，行为不变，不需要迁移。
- **`queued` 进入 `requestDigest` 之外的载荷**。`requestDigest` 只覆盖模型传入的参数，所以同一个 `agent_spawn` 调用重放得到同样的摘要；`queued` 是服务端决策，只在受理载荷里出现，重放按已持久化的受理事件处理。
- **投影规则**：`started` 只能跟在带 `queued` 的受理之后，且任务未结算、未 `dispatched`；重复的 `started` 是精确重放。带 `queued` 但未 `started` 的任务不能出现 `dispatched`。排队任务在没有 `started` 的情况下被取消，按现有"准备阶段"结算（`settlement.phase = 'preparation'`，`evidence.stage = 'accepted'`），不会创建子会话。
- **取消原因不新增枚举值**。`reason` 仍是现有的停止原因（`task-cancelled`、`parent-stop`、`shutdown`）。"排队中被取消"由结算证据区分：`phase: 'preparation'`、`evidence.stage: 'accepted'`，并且没有 `agent.task.started`。新增原因枚举会同时改协议、投影、Studio 三处 schema 和现有视图校验，收益只有一个文案。
- **重启恢复复用现有路径**。排队任务只有受理事件，没有子会话，恢复时落在"准备阶段"分支，结算为 `interrupted`，原因 `preparation-interrupted`。不需要新增恢复代码。
- **槽位口径**：根"运行中" = 未结算且不在队列中的任务（含 `preparing`、`running`、`cancelling`、`blocked`）。队列中的任务不占槽位。被取消的排队任务在清理期间转为"运行中"口径直到结算，与已有任务一致。
- **FIFO 不被超车**：根下已有排队任务时，新任务一律排队，即使恰好有空位，保证按受理顺序启动。
- **队列上限**：每个根未结算任务总数（运行加排队）最多 16，即最多 12 个排队；全进程排队最多 64 个。超出返回 `agent-task-capacity`。没有这两个上限，模型可以无限堆积排队任务。停止全部事件 `agent.tasks.stop-requested` 的 `taskIds` 上限相应从 4 提到 16，Studio 的停止回执同样放宽到 16。旧事件仍然合法。
- **资源**：排队任务在受理前已经通过 `host.reserve`，所以它持有 Generation 租约、项目文件夹绑定，`isolation: "worktree"` 的任务在排队期间已经建好 worktree（受每项目 8 个 worktree 的上限约束）。把 reserve 推迟到启动时会让"工具集与受理事件一致"的检查、项目绑定快照和 worktree 错误提示（模型需要在 `agent_spawn` 调用里立即得到）都变成异步。这里选择保持受理时一次性预留，代价是排队期间占用租约，最多 64 个。
- **启动由服务内部的泵触发**：任何任务结算后，用 `setImmediate` 在任务网关内按受理顺序启动排队任务；`retry()` 也会运行一次泵，用于写 `started` 事件失败后的重试。写 `started` 失败时任务留在队列里，状态仍是 `queued`，下一次泵再试。
- **`queuePosition` 在读取快照时按受理顺序计算**，不存储。前面的任务启动或被取消都会产生状态转换通知，观察者重新读取就能看到新的位置。
- **截止时间**：任务启动（`started` 事件的 `occurredAt`，非排队任务用受理事件的 `occurredAt`）加 10 分钟。排队时间不计入。

## 合同变化

| 位置 | 变化 |
| --- | --- |
| 事件 `agent.task.accepted` | 载荷新增可选 `queued: true` |
| 事件 `agent.task.started`（新） | 载荷 `{ version: 1, taskId }`，仅用于带 `queued` 的任务 |
| 事件 `agent.tasks.stop-requested` | `taskIds` 上限 4 → 16 |
| 会话投影 `SessionAgentTask` | 新增 `queued?: true`、`started?: { sequence, ... }` |
| 任务视图 `AgentTaskView`（协议与 Studio 镜像） | `queuePosition?: 正整数`，仅当 `status === 'queued'` 时允许 |
| 视图状态 | `queued` 已在枚举中，本次开始使用 |
| `agent_spawn` / `agent_status` / `agent_wait` 结果 | 任务条目可带 `status: 'queued'` 与 `queuePosition`；`agent_spawn` 描述新增排队说明 |
| `POST /sessions/:id/tasks/stop-all` | 回执最多 16 个任务（原 4 个） |
| 服务行为 | 容量满时受理为排队而不是 `agent-task-capacity`；`agent-task-capacity` 仍用于父回合 16、根未结算 16、进程排队 64 |
| HTTP 契约夹具 | 新增 `test/fixtures/http-contract/taskQueue.json`（4 个运行加 1 个排队的任务树与排队任务详情） |

## 状态与流程

```
spawn ──受理(无空位)──> accepted(queued:true) ──空位──> started ──> preparing ──> running ──> settled
   │                         │
   └─受理(有空位)─> preparing  └─取消/停止/关闭──> 准备阶段结算 cancelled
                              └─重启──> 准备阶段结算 interrupted(preparation-interrupted)
```

## 测试要点

- 第 5 个起排队；位置编号；空位出现后按受理顺序启动并写 `started`。
- 排队计入每回合 16、根总数 16；进程上限只数运行中的任务。
- 截止时间从启动算起（伪造时钟验证，改回受理时间会失败）。
- `agent_cancel`、父回合停止、停止全部、服务关闭都能结算排队任务，不创建子会话、不写 `started`。
- 重启后排队任务为 `interrupted`。
- 写 `started` 失败后保持排队，`retry` 后继续。
- 投影：非法的 `started`/`dispatched` 顺序被拒绝，增量与全量投影一致。
- 契约：协议与 Studio 视图 schema、HTTP 契约夹具、任务面板文案。
