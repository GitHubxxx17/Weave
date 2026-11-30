# MCP 提示词模板作为斜杠命令设计

状态：已实现（2026-11-30）。对应任务 R10-08 的 PR C。前置：PR A（Streamable HTTP）、PR B（资源）、R10-07（统一斜杠命令，`2026-11-30-unify-slash-commands-design.md`）。

## 评审结论

### 来自任务说明（已定的产品决定）

1. 已信任服务的 `prompts/list` 作为斜杠命令出现在 R10-07 的统一清单里，`source: 'mcp'`，限定名 `<服务名>:<提示词名>`，按 R10-07 的裸名规则解析。
2. 选中后：有参数的提示词，在输入框上方显示一个简单的参数表单（按 MCP 声明的参数名，必填项标注），确认后调用 `prompts/get`，把返回的消息文本**插入输入框草稿**（不直接发送），并注明来源；返回的非文本内容只显示类型说明。
3. 调用 `prompts/get` 的接口受全局本地准入守卫覆盖。

### 本文的取舍

- **“服务名”取服务 id**（`config.id`，小写字母、数字、连字符，最多 24 个字符）。显示名称可以有空格和任意字符，不适合作为输入的限定名；插件命令的限定名同样用插件 id。
- **清单仍是唯一来源**：`GET /commands` 在内置与插件命令之后追加 MCP 提示词命令；只包含状态为“已信任、已启用、已连接”的服务（撤销、停用、断开或内容变化后立即消失）。提示词变化（`list_changed`）会让连接刷新列表，下次读取清单时生效。
- **`kind` 仍是 `prompt`，但没有 `prompt` 文本**，改由 `mcp: { serverId, promptName, arguments[] }` 描述；`CommandListItem` 的校验改为“`prompt` 命令带 `prompt`，MCP 命令除外”和“只有 MCP 命令带 `mcp`”。
- **与内置命令同名**时标 `shadowed: true`，规则同插件命令：裸名先找内置，限定名始终可用。多个来源（插件或 MCP）同名时，裸名回车提示“有多个同名命令”。
- **参数校验在 Server**：只接受提示词声明过的参数，必填项必须给出，参数值最多 8 KiB，最多 16 个；校验失败是 400。不在清单里的提示词或服务不满足条件是 404。服务端读取失败是 502，错误文本固定，不含服务原始信息。
- **结果只返回文本与类型**：文本消息保留文本；图片、音频、资源等返回 `{ type: 'other', kind }`，内容不传到 Studio。文本里命中请求头密钥值的部分替换为 `[REDACTED]`。
- **草稿格式**：第一行注明来源 `[来自 MCP 服务「<名称>」的提示词 <提示词名>，第三方内容，发送前请检查]`，其后依次是各消息的文本，助手角色消息前加 `[assistant] `，非文本内容写成 `[非文本内容：<类型>]`。用户可以编辑后再发送。
- **输入 `/name 参数文本` 不解析成参数**：MCP 提示词按名称声明的参数填写，裸名加回车和在选择器里选择一样打开表单。
- **参数表单不是 `<form>`**：它渲染在输入框所在的 `form.composer` 里，嵌套表单的提交会冒泡成“发送消息”。表单改为 `role="group"`，按钮是普通按钮，输入框里按 Enter 只触发“插入输入框”并阻止冒泡。（界面自查时发现，已加测试。）
- **不新增依赖，不新增事件类型，没有 preload 桥。**

## 契约变化

- **`GET /commands`**：`CommandListItem` 增加可选 `mcp`（`serverId`、`promptName`、`arguments[]` 含 `name`、`description?`、`required?`）；`source: 'mcp'` 的条目 `kind` 为 `prompt` 且不带 `prompt`，`qualifiedName` 为 `<服务 id>:<提示词名>`，`name` 为提示词名，`title` 取提示词标题，没有标题时用名称。
- **新路由 `POST /mcp/prompts/get`**：请求 `{ serverId, name, arguments?: Record<string, string> }`（严格对象）；响应 `{ serverId, name, serverLabel, description?, messages: [{ role: 'user' | 'assistant', parts: ({ type: 'text', text } | { type: 'other', kind })[] }] }`。路由在 `/mcp/*` 之下，被现有的 `managementWriteGuard` 与全局本地准入守卫覆盖（伪造 Host/Origin、`text/plain` 被拒）。
- **`@weave/mcp-client`**：`McpConnection` 增加可选 `prompts`、`getPrompt(name, args, { signal })`；连接选项增加 `onPromptsChanged`。
- **Studio**：新增 `useMcpPrompt`、`McpPromptFormView`、`getMcpPrompt`；`useCommandPicker` 返回 `mcpPrompt` 控制器；`resolveInvocation` 增加 `mcp` 类型。

## 测试

- `packages/mcp-client/test/prompts.test.ts`：列出（含不可用名称被跳过）、`prompts/get` 文本与非文本、未列出与缺必填参数、`list_changed` 刷新。
- `apps/server/test/mcp-prompts-api.test.ts`：路由守卫（伪造 Host、伪造 Origin、`text/plain`）、严格校验、错误映射。
- `apps/server/test/mcp-prompts.test.ts`：经真实 Server 的清单字段与限定名、保留名 `shadowed`、参数校验、未信任服务与撤销信任后不再列出或服务。
- `apps/studio/test/mcp-prompt-commands.test.tsx`：解析规则、选择器标记、参数表单与必填校验、插入草稿且不发送、无参数直接运行、裸名回车、失败显示。

## 界面自查

选择器里的 MCP 命令、参数表单（必填项标注）、插入后的草稿，浅色与深色各一张。
