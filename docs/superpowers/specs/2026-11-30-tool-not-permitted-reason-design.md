# 工具被拦截时说明原因

## 评审结论

来自任务说明：

- 区分三类拦截原因：Agent 白名单、子任务权限交集、其他运行权限。
- 给模型的错误信息写明当前 Agent 的显示名、被拦截的工具名和可用工具（最多 20 个）。
- Studio 工具卡片对 `tool-not-permitted` 显示中文说明。
- 错误码 `tool-not-permitted` 不变，只追加结构化原因字段，同步 Studio 的手写 schema。

自己的取舍：

- 字段放在 `tool-result.created` 事件和运行时 `tool-result` 事件上，名为 `errorReason`、`errorAgentId`、`errorAgentName`，均为可选、只追加。旧事件没有这些字段，Studio 不显示说明，行为不变。
- 增加 `errorAgentName`：显示名在拦截时已知，随事件记录后，即使 Agent 之后被改名或删除，历史卡片仍能显示当时的名字。Studio 因此不需要为说明文字再查 Agent 列表。
- 子任务里"父任务本来就没有的工具"也归为 `task-scope`（子任务只能是父任务工具集的子集）；子 Agent 自己的白名单拒绝的归为 `agent-allowlist`。
- 未登记在本次运行授权里、又不属于上述两类的已注册工具，仍为 `run-authority`，消息保持原样。
- `tool-not-found`（工具根本未注册）不变。

## 契约变化

- `ToolExecutionError`（`@weave/runtime`）新增可选 `reason`、`agentId`、`agentName`。
- `createAgentToolAuthority` / `deriveAgentToolAuthority` 新增可选 `agentName`，仅用于拒绝消息。
- 运行时 `tool-result` 事件、`tool-result.created` 事件载荷、Turn 摘要的 `toolResults[]`（`GET /sessions/:id`）新增可选 `errorReason`（`agent-allowlist | task-scope | run-authority`）、`errorAgentId`、`errorAgentName`。
- Studio 的手写 schema（`agent-types.ts`、`workspace-types.ts`）同步。

## 模型看到的消息

- Agent 白名单：`当前 Agent「只读审查员」不允许使用工具 write_file；可用工具：read_file、…`（超过 20 个时写 `等共 N 个`）。
- 子任务权限交集：`当前子任务的权限范围不包含工具 write_file（…）；可用工具：…`。
- 其他：`The tool is outside the active run authority`（不变）。
