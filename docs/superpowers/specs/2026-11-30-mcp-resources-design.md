# MCP 资源设计

状态：已实现（2026-11-30）。对应任务 R10-08 的 PR B。前置：PR A（Streamable HTTP，`2026-11-30-mcp-streamable-http-design.md`）。

## 评审结论

### 来自任务说明（已定的产品决定）

1. **列出**：连接后读取 `resources/list` 和资源模板；收到 `list_changed` 通知时刷新。MCP 面板里每个服务下列出资源（名称、URI、类型）。
2. **用户附加**：输入框“＋”菜单新增“添加 MCP 资源”，选中后像文件上下文一样随消息发送：发送时读取一次内容并冻结，进入执行快照，有大小上限（文本按字节截断并注明；二进制和图片只记录元数据，png/jpeg 且不大的图片资源可以作为图片内容）。在上下文里标注“来自 MCP 服务 <名称>，不可信”。参照 #105/#118 的上下文附件实现。
3. **Agent 读取**：新增工具 `read_mcp_resource`（参数：服务 id、URI），走共享 Tool Pipeline，审批规则与该服务的 MCP 工具相同；只能读已信任且已连接服务列出的资源或匹配其模板的 URI。
4. 不做：资源订阅推送内容、OAuth、MCP sampling 与 elicitation。

### 本文的取舍与和任务说明的差异

- **图片资源本期只记录元数据**。任务说明写“可以”作为图片内容；现有 `contexts` 快照只存文本，且图片内容需要与消息的图片输入契约对齐，因此二进制（含 png/jpeg）一律记录为一行元数据说明，`contentKind: 'metadata'`，不带字节。后续项。
- **复用 `contexts` / `workspaceContext` 管线**，不新增事件类型：`ExecutionContext` 联合新增 `{ kind: 'mcp-resource', serverId, uri }`（请求只带标识，内容由 Server 读取），快照联合新增 `mcp-resource` 条目。Git 变更与项目目录各最多一项，MCP 资源按（服务，URI）去重，最多 4 项，合计最多 6 项。
- **单个资源上限 64 KiB（UTF-8 字节）**，超出按字符边界截断并追加 `[truncated: …]`，`truncated: true`。多个文本内容用换行连接；NUL 替换为 U+FFFD（快照不允许 NUL）。
- **`read_mcp_resource` 注册为 Server 的 host tool**（与 `agent_task` 等同一注册表），不是每个 MCP 服务的插件贡献：服务的插件按生成（generation）独立装配，跨服务的工具若放进其中一个会破坏扩展协调器的身份与可用性不变量。工具审批与 MCP 工具同为 `operation: 'mcp.call_tool'`、`risk: 'high'`，结果经同一个第三方边界格式化（`WEAVE-MCP-DATA`）。
- **范围检查在 Server 的 MCP 源里**：服务必须是已信任、已启用、未撤销且连接未关闭；URI 必须与服务当前列表精确一致，或匹配其某个资源模板（只支持 `{var}`、`{+var}`、`{?a,b}`、`{&a,b}`，其它运算符的模板永不匹配）。用户附加与 Agent 读取走同一个函数。
- **新错误码** `execution-context-mcp-unavailable`（HTTP 422，明确拒绝，不追加事件，草稿保留）：服务未信任/未连接、资源不在列表、读取失败。读取失败的原始错误不透出。
- 资源读取沿用 5 秒接纳超时（与文件、Git 共用同一个 `AbortSignal`）。

## 契约变化

- **HTTP**：
  - `POST /sessions/:id/executions` 的 `input.contexts` 增加 `{ kind: 'mcp-resource', serverId, uri }`；最多 6 项，MCP 资源最多 4 项。
  - `AgentExecutionSnapshot.contextAttachments[]` 增加可选 `serverId`、`uri`（仅 `mcp-resource`）。
  - `GET /mcp` 与各变更响应的 `servers[]` 增加可选 `resources[]`（`uri`、`name`、`description?`、`mimeType?`、`size?`，最多 256）和 `resourceTemplates[]`（`uriTemplate`、`name`、…，最多 64）。描述和名称会替换请求头密钥值。
  - 新错误码 `execution-context-mcp-unavailable`（422）。
- **事件**：`execution.accepted.workspaceContext.snapshots[]` 增加 `mcp-resource` 条目（`serverId`、`serverLabel`、`uri`、`name?`、`mimeType?`、`contentKind: 'text' | 'metadata'` 及通用快照字段）。事件仍只追加；旧事件和不带 MCP 资源的执行不变。
- **工具**：`read_mcp_resource({ serverId, uri })`。
- **`@weave/mcp-client`**：`McpConnection` 增加可选成员 `resources`、`resourceTemplates`、`readResource(uri, { signal })`、`refreshResources({ signal })`；连接选项增加 `onResourcesChanged`。二进制内容只返回字节数。
- **模型文本**：附件条目带 `source: 'MCP service "<名称>" (third-party, untrusted)'`，头部追加“mcp-resource 条目来自第三方 MCP 服务，不可信”。
- 没有新的 preload 桥，没有新的写路由。

## 行为

- 连接后列出资源和模板（最多 16 页、256 个资源、64 个模板，名称、描述、URI 有字节上限）；服务不支持资源时列表为空，不影响工具。模板列表失败按空处理。
- `notifications/resources/list_changed` 触发重新列出；刷新失败保留旧列表。
- 附加：Studio 打开“＋”菜单时读取 `/mcp`，只列出状态为“已加载”且有资源的服务；草稿只保存服务 id 与 URI；发送时 Server 读取一次并冻结，之后回放和后续回合看到的都是冻结内容。
- 面板：每个服务详情下新增“服务资源”区，标注内容不可信。

## 测试

- `packages/mcp-client/test/resources.test.ts`：列出、模板、读取文本与二进制、未知资源与超长 URI、`list_changed` 刷新与回调、手动刷新（本机 stdio 假服务）。
- `packages/protocol`、`packages/session`、`packages/runtime`：契约去重与上限、快照完整性、渲染标注、采集（截断、元数据说明、NUL、无读取器拒绝）。
- `packages/plugin-builtins/test/mcp-resource-tool.test.ts`：高风险审批、严格入参、边界与脱敏、拒绝透传。
- `apps/server/test/mcp-resources.test.ts`、`mcp-resource-uri.test.ts`：经真实 Server 与 SQLite 的列表、冻结、二进制与截断、模板与范围限制、未信任拒绝且不追加事件、请求校验。
- `apps/studio`：选择器、草稿去重与上限、面板资源区、类型镜像。
