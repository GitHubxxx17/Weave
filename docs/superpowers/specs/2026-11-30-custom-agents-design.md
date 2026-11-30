# 自定义 Agent 设计

日期：2026-11-30。状态：实现契约（R10-12，分两个 PR：运行时与选择器 / 设置页）。

## 评审结论

### 来自任务说明（已定的产品决定）

1. Agent 定义：id、显示名、描述、附加提示词（追加在默认系统提示词之后，不替换安全相关段落）、工具白名单（工具名列表，支持 `mcp_*` 这类前缀通配；不写表示全部）、可选默认 Provider/模型与推理强度。
2. 只能收窄，不能放宽：自定义 Agent 只能限制工具、追加提示词，不能绕过权限模式、审批、工作区与敏感路径规则。白名单之外的工具既不出现在发给模型的工具列表里，Tool Pipeline 也会拒绝。
3. 来源：用户级（设置页创建，存 Server 的 SQLite，可就地更新）；项目级（`.weave/agents/*.md`，前置块写字段，正文是附加提示词）。项目级与 `AGENTS.md` 一样视为项目提供的数据，不走单独的信任流程，界面标明来源文件路径。同名时项目级覆盖用户级，界面提示。
4. 使用：输入框在权限模式旁选择 Agent（默认 "Weave Agent"）；选择按会话记住（会话事件只追加记录切换，投影出当前 Agent）；新会话用上次选择。`agent_spawn` 新增可选参数 `agent`，子任务工具集为父任务当前权限与该 Agent 白名单的交集。执行快照记录 Agent id 与定义摘要（哈希），历史页与 `/status` 显示当前 Agent。
5. 设置页（PR B）：新增"Agent"分类，列表（用户级可编辑、项目级只读并显示路径）、新建/编辑表单（工具白名单多选，列出当前可用工具）、删除。
6. 接口：`GET /agents?projectId=`（合并后的清单，含来源）、`POST/PUT/DELETE /settings/agents`；受全局本地准入守卫覆盖；局域网模式下写接口只允许本机。
7. 不做：Agent 市场与分享、Agent 之间自动交接、为 Agent 单独设置权限模式上限。

### 实现时的取舍（与代码现状的差异）

- **工具收窄放在 Tool Authority，不改 Pipeline。** 根执行和子任务的工具集本来就由 `createAgentToolAuthority` / `deriveAgentToolAuthority` 捕获，条目之外的工具既不进入发给模型的列表（`agentToolInstructionView`），也在 `assertAuthorizedTool` 被拒（`tool-not-permitted`；注册表里没有的名字仍是 `tool-not-found`）。白名单作为这两个函数的过滤参数 `allowTool` 生效，因此"工具列表"与"管线"两处由同一份捕获保证一致，且父任务已被收窄的集合再被子 Agent 白名单过滤，天然是交集。
- **Agent 引用写进已有的请求快照。** `turnRequestMetadataSchema` 增加可选 `agent: { id, digest? }`。执行被接受时 Server 在 `resolveInput` 里重新解析并写入 digest（客户端只需给 id）。该字段随 `execution.accepted`、`turn.started.request` 与子任务的 `agent.task.accepted.settings` 一起持久化，所以"执行快照"不需要新事件。
- **运行时校验 digest。** Runner 启动前按 id 重新解析；找不到或 digest 不一致（排队期间定义被改）则该次执行以 `agent-invalid-input` 失败，提示重新发送。不静默改用新定义，否则快照里的哈希就不真实。
- **附加提示词随授权令牌绑定。** 根执行在解析时、子任务在 `reserve` 时把 `{id, displayName, prompt}` 绑定到该次运行的 tool authority（WeakMap），`instructions` 回调从令牌读取，不再次读文件。这样 worktree 里的子任务与父任务应用同一份文本，不依赖 worktree 里是否带有未提交的 `.weave/agents` 文件。附加提示词放在所有其它段落（权限、环境、AGENTS.md、插件段、Skill 段）之后。
- **会话选择用新的核心事件 `agent.selected`**（`{ agentId }`，`weave` 表示默认），投影为 `SessionProjection.agentId` 与 `SessionDetail.agentId`；`PUT /sessions/:id/agent` 追加事件，值未变时不追加。fork 复制该事件。Server 不在此处校验 id 是否存在（项目级文件依赖项目文件夹），不存在的 Agent 在下一次执行被接受时以 `execution-invalid-input` 拒绝，Studio 在清单里找不到所选 Agent 时回落到默认。
- **新会话的"上次选择"放在 Studio 的 localStorage**（与权限模式、推理强度等输入框偏好一致），不新增服务端偏好表。
- **默认 Provider/模型/推理强度由 Studio 在选择 Agent 时应用**为输入框的当前选择，用户之后仍可改；Server 不覆盖用户在请求里给出的值。
- **写接口的"仅本机"沿用 `git-api` 的做法**：检查对端地址为回环地址（测试可注入 `agentRemoteAddress`）。`GET /agents` 只读，不限制。全局本地准入守卫仍先于路由运行，拒绝伪造 Host/Origin 与 `text/plain`。
- **最小写接口放在 PR A，PR B 只做设置页。** 运行时的测试需要能创建用户级 Agent，所以 `POST/PUT/DELETE /settings/agents` 随 PR A 一起交付；PR B 在其上增加设置页界面。
- **项目级文件格式不引入 YAML 依赖。** 前置块只接受 `name`、`display-name`、`description`、`tools`、`provider`、`model`、`reasoning-effort` 七个键；未知键、重复键或名称与文件名不一致都会让该文件被拒绝并出现在 `GET /agents` 的 `invalid` 列表里，避免拼错 `tools` 后静默变成"全部工具"。`tools` 可写成 `a, b`、`[a, b]` 或 `- a` 列表；空表示不允许任何工具。

- **设置页需要"当前可用工具"清单（PR B）**：现有接口没有列出工具的路由，新增只读 `GET /agents/tools`，返回当前 Generation 工具注册表的 `{ name, description, readOnly }`（按名称排序）。白名单多选从中列出；不在清单里的名字或前缀（如 `mcp_*`）用文本框补充。编辑器放在页面内，不另开对话框；删除需要二次点击确认。用户级可编辑；项目级只读，显示文件路径与"覆盖同名用户 Agent"提示；无效文件单独列出原因。

## 契约变化

- HTTP：`GET /agents?projectId=`、`GET /agents/tools`（PR B）、`POST /settings/agents`、`PUT /settings/agents/:id`、`DELETE /settings/agents/:id`、`PUT /sessions/:id/agent`；`GET /sessions/:id` 增加可选 `agentId`。
- 会话事件：新增核心事件 `agent.selected`。`turn.started.request`、`execution.accepted.input`、`agent.task.accepted.settings` 增加可选 `agent`。
- 工具：`agent_spawn` 增加可选参数 `agent`（Agent id）；找不到时返回 `agent-task-agent-unavailable` 错误结果。
- Runtime：`AgentRunRequest.agent`、`AgentInstructionsContext.agent`、`createAgentToolAuthority({ allowTool })`、`deriveAgentToolAuthority({ agent, allowTool })`、`AgentTaskServiceOptions.resolveAgent`。
- 无新依赖。

## 存储

用户级定义存 `custom_agents(id, definition_json, updated_at)`，在共享数据库里按操作打开，更新就地进行（用户配置，ADR 0005 修订范围）。读到不再通过校验的行时忽略该行，不放宽限制。

## 安全边界

- 定义只能提供：工具白名单（只会删减工具）和附加提示词（只会追加在末尾）。它不提供任何放宽权限模式、审批、工作区或敏感路径规则的字段，`agentDefinitionSchema` 是严格对象。
- 子任务从不继承父 Agent：未指定 `agent` 时跑默认 Agent，但工具集仍是父任务当前集合的子集（原有规则）。
- 项目级文件必须解析在 `.weave/agents` 之内（符号链接不能指向目录外），单文件不超过 64 KB，最多读取 50 个。

## 测试

定义解析与校验（前置块、字段、重名、未知键）；白名单通配；工具集收窄与管线拒绝；不能放宽（白名单里列出的工具若不在父任务集合内仍不可用）；附加提示词位置；`agent.selected` 投影与 fork；`agent_spawn` 的 `agent` 参数与交集；执行快照里的 Agent 与摘要；项目级覆盖用户级；HTTP 守卫与仅本机；Studio 选择器。
