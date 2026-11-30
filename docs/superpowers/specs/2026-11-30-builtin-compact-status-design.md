# 内置 /compact 与 /status 命令设计

前置：[模型摘要压缩上下文设计](2026-11-30-context-model-summary-design.md)（PR A，已合并）。本设计只覆盖手动压缩入口与状态卡，以及"内置命令"与插件命令共存的规则。

## 评审结论

### 来自任务说明（已定的产品决定）

1. **/compact**：Server 新增 `POST /sessions/:sessionId/compact`，仅在该会话没有运行中或排队中的执行时允许（否则 409 并说明原因），走执行服务现有的会话闸门，不另起并发路径。Studio 输入框输入 `/compact` 选中后直接调用，不发给模型作为普通消息。
2. **/status**：纯前端命令，不调用模型，在对话区显示一张状态卡（不写入会话事件）：当前模型与推理强度、权限模式、上下文占用（最近一次的估算与窗口）、最近一次压缩、运行状态与排队数、项目文件夹、记忆访问级别。
3. **内置命令与插件命令**：命令选择器里内置命令排在前面并标"内置"。插件命令与内置命令重名时，内置优先，插件那条在列表里显示冲突提示（或在 Server 侧拒绝注册，二选一并写进设计）。

### 本设计自己做的取舍

| 取舍 | 理由 |
| - | - |
| 重名冲突选"列表里显示冲突提示"，不在 Server 侧拒绝 | 内置命令是 Studio 的概念，Server 不知道 Studio 有哪些内置命令；拒绝注册会让一个本来合法的插件因 Studio 版本不同而加载失败。冲突的插件命令仍显示、置灰、不可选，输入 `/名称` 一律执行内置命令 |
| 请求体带 `provider`、`model`、`reasoningEffort` | 摘要使用"会话当前模型"，而当前模型是 Studio 的选择（每次发送时随请求带上），Server 并不记录。其余校验与执行请求一致：provider 不存在返回 400 并写入 `context.compaction-failed` |
| 无可压缩内容返回 `200 {status:'skipped'}`，不是错误 | 用户的意图（压缩）无需任何操作即已满足；界面提示"没有可压缩的更早对话" |
| 归档会话返回 409 `session-archived` | 归档会话不接受新事件 |
| 手动压缩只保留最近 2 个用户回合（PR A 的 `keepRecentTurns`），没有"当前回合" | 手动时会话空闲；与任务说明"至少最近 2 个用户回合"一致 |
| 摘要期间会话闸门被占用 | 闸门串行化同会话的新执行与归档、重命名等生命周期变更，所以摘要调用期间提交新消息会等待；这是预期行为，也避免压缩与运行并发写同一会话 |
| `/compact`、`/status` 带多余参数时忽略参数 | 这两个命令不接收参数；保留参数位置以便之后的内置命令（如 `/review`）复用同一机制 |
| `/status` 的"记忆访问级别"取项目与用户两个范围各自的级别 | 记忆按 scope 授权，会话相关的范围是该项目与用户；读取失败显示"未知"，不阻止状态卡显示 |
| 内置命令表是代码常量，处理在 `useBuiltinCommands` | 后续内置命令（任务 R10-03 的 `/review` 等）只需在表里加一项并在 hook 里加一个分支 |

## 契约变化

### HTTP

`POST /sessions/:sessionId/compact`，`Content-Type: application/json`，由全局本地准入守卫（`local-request-guard.ts`）覆盖：伪造 Host/Origin 返回 403，非 JSON 请求体返回 415。

请求体（严格对象）：

```json
{ "provider": "mock", "model": "weave-local-demo", "reasoningEffort": "low" }
```

响应：

| 状态 | 体 | 含义 |
| - | - | - |
| 200 | `{ "status": "compacted", "compaction": { compactionId, trigger: "manual", coveredThroughMessageId, coveredThroughSequence, provider, model, tokensBefore, tokensAfter, usage? } }` | 已追加 `context.compacted` |
| 200 | `{ "status": "skipped", "reason": "nothing-to-compact" }` | 没有可压缩的更早对话，未调用模型，未写事件 |
| 400 | `invalid-request` / `agent-provider-unavailable` | 请求体不合法；所选 Provider 不可用（同时写 `context.compaction-failed`） |
| 404 / 410 | `session-not-found` / `session-deleted` | |
| 409 | `execution-busy` | 会话有运行中或排队中的执行；消息："会话有正在运行或排队中的执行，请等待结束后再压缩" |
| 409 | `session-archived` | 归档会话 |
| 502 | 摘要失败的错误码（如 `compaction-empty`、厂商错误码） | 已写 `context.compaction-failed` |
| 503 | `compaction-unavailable` / `execution-closed` | |

没有新事件类型：成功时写 PR A 的 `context.compacted`（`trigger: 'manual'`，无 `turnId`），失败时写 `context.compaction-failed`。

### Server

- `AppOptions.sessionCompaction`：`{ compact(input) }`，在 `main.ts` 用 `createContextCompactor` 与 Provider Registry 组装，并包在与会话生命周期变更相同的 `withSessionIdle` 里（含 Agent 任务会话闸门）。
- 新文件 `session-compact-api.ts`，`app.ts` 只加一行注册。

### Studio

- 内置命令表 `builtin-commands.ts`；选择器条目 `PickerCommand`（`builtin`、`conflict` 标记）。
- `useCommandPicker` 新增 `onBuiltin` 与 `runBuiltin(draft)`；`use-message-submission.ts` 在发送前检查 `runBuiltin`，命中则不发送消息。
- `useBuiltinCommands`：`/compact` 调用 `compact-api.ts` 后重新读取会话详情（分隔条随 PR A 的 `compactions` 出现）；`/status` 在本地生成状态卡。进行中显示"正在压缩上下文…"。
- 状态卡是 Studio 本地状态，不写入会话事件，刷新后消失。

## 测试

- Server：成功写入 `context.compacted`；`skipped` 不写事件；运行中/排队中 409；非法请求体、未知/归档会话；Provider 不可用返回 400 并记录；未配置 503；全局守卫表增加该路由（伪造 Host/Origin、`text/plain`、表单提交被拒）。
- Studio：选择器排序与冲突处理；`/compact` 经选择器与输入发送都不产生模型请求；409 原因显示；`/status` 卡片内容与关闭；compact 客户端的契约解析。

## 不做

辅助模型配置；`/compact` 的参数（如自定义保留轮数）；把状态卡写入会话。
