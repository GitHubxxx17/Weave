# 用户配置的 Hooks 设计

状态：已实现（R10-11，PR A #193 运行时，PR B `feat/user-hooks-settings` 设置页与接口）。

## 评审结论

### 来自任务说明的产品决定

1. **范围**：只支持用户级 Hooks，由用户在设置页配置。项目内 `.weave/hooks.json` 会让克隆来的仓库运行任意命令，需要信任机制，记为后续项。
2. **事件**（沿用 Kiro 的五个名字）：
   - `userPromptSubmit`：用户消息受理前。退出码 2 拒绝这条消息，stderr 作为原因显示给用户。退出码 0 且有 stdout 时，stdout 作为附加上下文随消息交给 Agent，标注“来自 Hook <名称>”，上限 8 KB。
   - `preToolUse`：工具执行前，早于审批，可按工具名 `matcher`（`*` 通配）匹配。退出码 2 阻止这次调用，stderr 作为结果返回给模型并标注来自 Hook。退出码 0 继续，照常审批。
   - `postToolUse`：工具执行后，只观察。
   - `stop`：一轮结束后，只观察。
   - `agentSpawn`：会话第一轮开始前，只观察。
   - 其他退出码或超时按该 Hook 的 `onError` 处理：`allow`（默认，记录警告后继续）或 `block`（当作退出码 2）。
3. **执行**：命令字符串用 `/bin/sh -c`（Windows 用 `cmd /c`，只在 macOS 实测）运行。工作目录是项目文件夹，没有则是用户主目录。环境变量过滤与 `run_command` 相同，再加 `WEAVE_HOOK_EVENT`、`WEAVE_SESSION_ID`、`WEAVE_PROJECT_DIR`。stdin 传带版本号的 JSON。默认超时 10 秒，可配 1 到 60 秒。stdout 与 stderr 各最多 64 KB。所有权限模式（含 yolo）下都运行。
4. **记录**：每次运行写一个只追加的会话事件（Hook 名称、事件、退出码、耗时、是否阻止、stderr 前 1 KB）。对话里在对应位置显示小标签，工具卡片显示 Hook 结果。
5. **配置存储**：Server 的 SQLite，属于用户配置，可就地更新（ADR 0005 修订）。字段：名称、事件、matcher、命令、超时、onError、启用。
6. **设置页**（PR B）：新增分类“钩子”，含列表、添加、编辑、启用/停用、删除、试运行，页面写明“Hook 以你的用户权限运行命令”。
7. **接口**（PR B）：`GET/POST/PUT/DELETE /settings/hooks`、`POST /settings/hooks/:id/test`；受全局本地准入守卫覆盖；Server 开放局域网时写接口和试运行只允许本机（参照 `storage-local-only`）。

### 与代码现状的差异和取舍

| 决定 | 取舍与理由 |
| --- | --- |
| 用一个内置插件实现 | 新增内置插件 `builtin-user-hooks`（`packages/plugin-builtins/src/user-hooks/`），Runner 与 Tool Pipeline 没有特殊分支。现有钩子点不足以表达“受理前拒绝消息”和“给某一轮附加上下文”，因此新增两个内核钩子，见下。 |
| `userPromptSubmit` 在受理前运行 | 受理发生在 `AgentExecutionService.launch` 的 `resolveInput`。Server 在那里调用 `weave.prompt.submit`，拒绝时抛 `execution-hook-blocked`（HTTP 422），消息不被记录，Studio 在输入框上方显示原因并保留草稿。 |
| 附加上下文如何交给 Agent | 受理时输入不能再改（`resolveInput` 禁止改动用户消息），因此上下文不写进用户消息。插件把它按“会话 + 消息文本摘要”暂存，回合开始组装指令时由 `weave.turn.context` 取出，追加到该回合的系统指令末尾，只对这一回合有效。暂存 30 分钟过期，每会话最多 20 条。 |
| `agentSpawn` | 在 `weave.turn.context` 中运行：会话的第一个 `turn.started` 后、第一次模型请求前。早于首次模型请求，晚于 `turn.started` 记录。 |
| `preToolUse` 的“阻止” | 用 `weave.tools.around`（包在整条管线外，早于审批）。阻止时不调用 `next`，直接返回结果内容 `[Hook <名称> 阻止了这次调用]` 加 stderr，工具不执行、不触发审批。 |
| `postToolUse`、`stop` 异步运行 | 它们只观察，在后台运行，不拖慢模型的下一步或回合结束。`postToolUse` 通过 `weave.tools.around` 在 `next` 返回后启动，因此只覆盖成功返回的调用，工具抛错的调用不触发。`stop` 用 `weave.turn.end`。 |
| 会话事件与 Studio 标签 | 事件类型 `builtin-user-hooks/hook-run`，由插件自己的事件定义校验并带一个投影。Studio 会话详情目前不投影插件事件，所以本版对话内的小标签只覆盖“阻止了工具调用”（识别结果开头的标记），消息被拒绝显示为输入框上方提示。`postToolUse`、`stop`、`agentSpawn` 与放行的运行只写事件，不在对话里显示。 |
| 空会话被拒绝时的记录 | 新会话在第一次受理前没有任何事件，向它追加插件事件会让会话缺少 `session.created`。因此消息被拒绝时，只有会话已有事件才写 `hook-run`；全新会话只显示原因。 |
| 插入到运行中回合的消息 | `delivery: 'insert'` 的消息不开新回合，它的 `userPromptSubmit` 上下文没有回合可用，暂存条目到期丢弃。 |

## 契约变化

### 内核钩子（`@weave/plugin`）

- `weave.prompt.submit`（wrap）：输入 `{ sessionId, text }`，输出 `{ action: 'allow', context: string[] } | { action: 'block', reason }`。风险等级 high。
- `weave.turn.context`（wrap）：输入 `TurnInfo`，输出 `string[]`，Server 追加到该回合指令。风险等级 medium。
- `hookImpacts` 新增两项，Studio `plugin-review.ts` 镜像同步，契约测试 `studio-hook-risk-mirror.test.ts` 保证一致。

### Runtime 与 HTTP

- `AgentExecutionErrorCode` 新增 `execution-hook-blocked`。`POST /sessions/:id/executions` 在 Hook 拒绝时返回 422 `{ error: { code: 'execution-hook-blocked', message } }`，`message` 形如“Hook <名称> 拒绝了这条消息：<stderr>”。
- Studio 的 `execution-hook-blocked` 处理：移除临时消息，显示 `message`，保留草稿。

### 会话事件

`builtin-user-hooks/hook-run`，载荷（`hookRunPayloadSchema`，严格）：

| 字段 | 含义 |
| --- | --- |
| `hookId`、`hookName` | 配置项 id 与名称 |
| `event` | 五个事件名之一 |
| `exitCode` | 退出码，被信号终止或未启动时为 `null` |
| `timedOut`、`durationMs` | 是否超时、耗时 |
| `blocked`、`outcome` | `ok`、`blocked`（阻止了动作）、`warned`（失败但放行） |
| `stderr` | stderr 前 1 KB（失败而 stderr 为空时写失败原因） |
| `contextBytes?` | `userPromptSubmit` 交给 Agent 的上下文字节数 |
| `turnId?`、`toolCallId?`、`toolName?` | 所属回合与工具调用 |

### Hook 配置（`UserHook`）

`id`、`name`（1 到 80 字）、`event`、`matcher?`（仅对 `preToolUse` 与 `postToolUse` 生效，`*` 通配，缺省匹配全部）、`command`（至多 4096 字符）、`timeoutSeconds`（1 到 60，默认 10）、`onError`（`allow` 或 `block`，默认 `allow`）、`enabled`（默认 true）。

SQLite 表 `user_hooks(id, position, name, event, matcher, command, timeout_seconds, on_error, enabled, updated_at)`，最多 100 条。读取时不符合 schema 的行被忽略，不会运行。配置在每次事件时重新读取，修改立即生效，无需重载 Generation。

### Hook 的 stdin（`schemaVersion: 1`）

JSON 对象，一行，无换行。字段随事件而定：

| 字段 | 事件 |
| --- | --- |
| `schemaVersion`（=1）、`event`、`sessionId`、`projectDir` | 全部 |
| `turnId` | `agentSpawn`、`preToolUse`、`postToolUse`、`stop` |
| `prompt`（用户消息文本） | `userPromptSubmit` |
| `toolName`、`toolCallId`、`toolArguments`（能解析为 JSON 时是解析后的值，否则是原文） | `preToolUse`、`postToolUse` |
| `toolResult`（`{ content, truncated }`，content 至多 16 KB） | `postToolUse` |
| `status`（`completed`、`failed`、`cancelled`）、`reason?` | `stop` |

新增字段不改版本号；删除或改变含义的字段必须升版本号。

### 退出码语义

| 退出码 | `userPromptSubmit` | `preToolUse` | 其他事件 |
| --- | --- | --- | --- |
| 0 | 放行，stdout 非空则作为上下文 | 放行，照常审批 | 记录 |
| 2 | 拒绝消息，stderr 为原因 | 阻止调用，stderr 返回给模型 | 记录，无其他效果 |
| 其他、超时、启动失败 | 按 `onError` | 按 `onError` | 记录警告 |

## 实现

- 进程：`/bin/sh -c`，独立进程组，超时先 `SIGTERM`，1 秒后 `SIGKILL` 整个进程组；shell 退出 300 毫秒后清理仍占着管道的后台进程。stdin 写入 JSON 后关闭。
- 环境：`filterCommandEnvironment`（去掉 `WEAVE_*` 与名称含 KEY、SECRET、TOKEN、PASSWORD 的变量），再加三个 `WEAVE_HOOK_*` 变量。基础环境与 `run_command` 相同（登录 shell 环境，缓存）。
- 输出：stdout、stderr 各保留前 64 KB；上下文每个 Hook 至多 8 KB（按 UTF-8 字节，不截断字符）。
- 顺序：同一事件的多个 Hook 按配置顺序串行运行；第一个阻止的 Hook 生效，后面的不再运行。
- 注册顺序：内置 Hooks 插件在内置命令插件之后、其他插件之前注册，因此它的 `weave.tools.around` 在最外层。

## 安全

Hook 以用户权限运行任意命令，只能由本机用户配置。PR A 只有存储层，没有写入口；PR B 的写接口和试运行受全局本地准入守卫覆盖，Server 开放局域网时只允许本机。Hook 不能改工具参数，不能调用模型。

## 测试

- `packages/plugin-builtins/test/user-hooks.test.ts`：matcher、schema、退出码判定、stdin 与环境、输出截断、超时终止进程组、启动失败。
- `apps/server/test/user-hooks-integration.test.ts`：五个事件的顺序与 stdin、环境过滤、`preToolUse` 在 ask、trust、yolo 下的阻止、`onError`、拒绝消息、上下文标注与 8 KB 上限、`agentSpawn` 只在首轮、配置修改立即生效。
- `apps/server/test/user-hook-store.test.ts`：存储读写、上限、坏行。
- `apps/studio/test/tool-step-hook-tag.test.tsx`：工具卡片的 Hook 阻止标签。

## 设置页与接口（PR B）

### HTTP 契约

| 路由 | 说明 |
| --- | --- |
| `GET /settings/hooks` | `{ hooks: UserHook[] }`，按创建顺序 |
| `POST /settings/hooks` | 请求体为不含 `id` 的 `UserHook`（`strict`），201 返回带 `id` 的 Hook |
| `PUT /settings/hooks/:id` | 整体替换除 `id` 外的字段；未知 id 返回 404 |
| `DELETE /settings/hooks/:id` | `{ deleted: true }`；未知 id 返回 404 |
| `POST /settings/hooks/:id/test` | 请求体为空或 `{}`。用该事件的示例输入运行一次，返回 `{ input, exitCode, timedOut, durationMs, stdout, stderr, truncated, spawnError?, outcome, reason }` |

错误统一为 `{ error: { code, message } }`：`user-hook-invalid`（400）、`user-hook-not-found`（404）、`user-hook-limit`（409，最多 100 条）、`user-hook-local-only`（403）、`user-hook-unavailable`（503）。

- 全部路由受全局本地准入守卫覆盖：伪造 `Host`/`Origin`、跨站请求返回 403，`text/plain` 请求体返回 415（见 `local-request-guard.test.ts` 与 `user-hook-api.test.ts`）。
- Server 开放局域网时，`POST`、`PUT`、`DELETE` 与试运行只接受回环地址的对端（`user-hook-local-only`，参照 `storage-local-only`）。`GET` 对持有访问令牌的 LAN 客户端开放，因为它只返回配置。
- 试运行在用户主目录下运行，环境与过滤规则同真实运行，超时用该 Hook 自己的设置。试运行不写任何会话事件。可以试运行已停用的 Hook。
- 契约夹具 `test/fixtures/http-contract/hooks.json` 由 Server 测试生成，Studio 的真实客户端解析它。

### Studio

设置页新增分类“钩子”（配置组，`hooks`）：列表显示名称、事件、工具匹配、超时、命令，可以启用或停用、试运行、编辑、删除（需二次确认）。表单字段：名称、事件、工具名匹配（只对工具事件显示）、命令、超时秒数、出错或超时时的处理、启用。页面顶部与表单内都写明“Hook 以你的用户权限运行命令”。试运行结果显示退出码、耗时、标准输出、标准错误与判定（通过、会阻止动作、失败但放行）。

取舍：试运行只对已保存的 Hook 开放（路由带 `:id`），编辑未保存的内容需要先保存。删除用行内二次确认，不弹对话框。

## 后续项

项目级 `.weave/hooks.json` 与信任机制；会话详情投影插件事件，以便在对话里显示 `postToolUse`、`stop` 的运行；Hook 修改工具参数；Hook 调用模型。
