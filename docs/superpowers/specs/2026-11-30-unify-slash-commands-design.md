# 统一斜杠命令的来源与重名规则设计

状态：实现中（`refactor/unify-slash-commands`，R10-07）。跨包：`plugin`、`plugin-builtins`、`server`、`studio`。

## 评审结论

### 来自任务说明（已定的产品决定）

1. **唯一清单在 Server**：`GET /commands` 返回全部命令，每条带 `source: 'builtin' | 'plugin'`（为 MCP 预留 `'mcp'`）、`kind: 'prompt' | 'action'`、`pluginId?`、`qualifiedName`。`compact`、`status` 作为 `kind: 'action'` 的内置命令在 Server 侧登记元数据（名称、描述、参数说明）；执行仍由 Studio 完成（`/compact` 调 #182 的接口，`/status` 显示状态卡）。Studio 删掉自己的名称表，只保留"action 名称 → 执行函数"的映射；Server 返回了 Studio 不认识的 action 时不显示。
2. **保留名**：内置命令名（`compact`、`status`、`review`，以及以后新增的）是保留名。
3. **插件命令都有限定名** `<pluginId>:<name>`，始终可用。
4. **裸名解析**：`/name` 先找内置命令；没有内置的，若只有一个插件命令叫这个名字就用它；有多个插件同名时，选择器把它们都列出来并显示限定名，用户必须选具体的一条（或输入限定名），直接输入裸名回车时提示"有多个同名命令"。
5. **不再因重名让插件装配失败**：插件命令与保留名同名，或与其他插件同名，插件照常加载；与保留名同名的那条命令只能用限定名调用，并在插件面板里显示提示。删掉 #181 引入的"命令重名即装配失败"逻辑，相应测试改为新规则。
6. **兼容**：已经在用的插件命令（裸名唯一的情况）行为不变。

不做：命令参数表单、命令权限、MCP prompts（R10-08 做）。

### 本 PR 的取舍

| 取舍 | 理由 |
| --- | --- |
| 内置 action 元数据放在 `@weave/plugin-builtins`（`builtinActionCommands`），Server 引用 | 该包已承载 `/review`，内置命令的定义集中一处；Server 已依赖它。Studio 不依赖任何 `@weave/*` 包，只镜像 HTTP 契约。 |
| `/review` 仍由内置插件 `builtin-commands` 贡献，但在清单里 `source: 'builtin'`、无 `pluginId`、`qualifiedName` 为 `review` | 实现不动（`/review` 行为不变），只在 Server 汇总时按"来自内置插件"归类为内置。内置命令的限定名就是它的名字。 |
| 保留名 = 内置 action 名 ∪ 内置插件贡献的命令名，在 Server 汇总时计算 | 以后新增内置命令只改一处，不需要另维护名单。 |
| 清单条目对"与保留名同名的插件命令"加 `shadowed: true` | Studio 无需自己知道保留名；选择器据此不提供裸名调用，并显示限定名。 |
| 插件列表条目（`GET /plugins`）新增可选 `shadowedCommands: string[]` | 插件面板据此显示"与内置命令重名，只能用 /<pluginId>:<name> 调用"提示，不用再请求 `/commands`。 |
| 同名命令的归属：`collect` 按注册顺序回调，Server 按各插件 `contributed.commands` 顺序逐个领取同名队列中的下一条 | `collect` 的回调不带插件 id；原来按名字映射在同名时会错配。用例构造两个同名且 prompt 不同的插件验证归属。 |
| 面板表单的命令绑定仍按 `(pluginId, name)` 查找 | 现有逻辑已按所有者过滤，同名不受影响；清单仍是同一份，不改面板契约。 |
| `plugin-registration-conflict`（命令重名）逻辑整体删除，不改成警告 | 任务说明要求插件照常加载；信息通过 `shadowed` 与 `shadowedCommands` 呈现。 |
| 裸名回车遇多个同名插件命令：提示"有多个同名命令"，不发送 | 与决定 4 一致；用户输入限定名或在选择器选具体一条。 |
| 选择器每个同名条目显示限定名；唯一的插件命令保持显示裸名 | 兼容决定 6，唯一命令外观不变。 |
| Studio 对未知 action（不在映射里）直接过滤，不进入选择器也不被调用 | 任务说明。以后 Server 新增 action 而旧 Studio 不认识时不会出现点了没反应的条目。 |

## 契约

### `GET /commands`

响应 `{ commands: CommandListItem[] }`，顺序：内置 action、内置 prompt（`review`）、各插件命令（按注册顺序）。

```ts
interface CommandListItem {
  name: string;             // 用户在斜杠后输入的名字
  qualifiedName: string;    // 内置：等于 name；插件：`<pluginId>:<name>`
  title: string;
  description?: string;
  argumentsHint?: string;   // 参数说明，如 action 的参数用法
  source: 'builtin' | 'plugin' | 'mcp'; // mcp 为 R10-08 预留，目前不会出现
  kind: 'prompt' | 'action';
  pluginId?: string;        // 仅 source 为 plugin
  prompt?: string;          // 仅 kind 为 prompt；含 $ARGUMENTS
  shadowed?: true;          // 插件命令与保留名同名：只能用限定名
}
```

- `kind: 'action'` 的条目没有 `prompt`；`kind: 'prompt'` 必有 `prompt`（Server 用 Zod 校验）。
- 内置 action：`compact`（参数：无）、`status`（参数：无）。
- 变更前条目为 `{ name, title, description?, prompt, pluginId }`；旧字段全部保留（`review` 的 `pluginId` 不再出现，因为它现在是内置命令）。

### `GET /plugins`

`PluginListItem` 增加可选 `shadowedCommands?: string[]`：该插件贡献的、与保留名同名的命令名。

### 其他

不新增写接口、事件类型或 preload 桥；不新增依赖。`@weave/plugin` 新导出 `qualifyCommandName(pluginId, name)`。

## Studio 行为

- `useCommandPicker` 读取清单后：`kind: 'action'` 且名称在 `commandActions`（`compact`、`status`）里才保留；其余 action 丢弃。
- 选择器条目：内置命令带"内置"徽标；同名的多个插件命令显示限定名；`shadowed` 的插件命令显示限定名并说明"与内置命令重名，只能用限定名调用"，可以选择（选中后插入限定名对应的提示词）。
- 解析规则（`resolveInvocation`）：
  1. 输入 `/<pluginId>:<name>`：按 `qualifiedName` 精确匹配；
  2. 输入 `/name`：先找内置（`source: 'builtin'`）同名；
  3. 否则插件命令中 `name` 相同且非 `shadowed` 的：恰好一个则用它，多个返回 `ambiguous`（提示"有多个同名命令，请用限定名：…"，不发送）；没有则按普通文本发送。
- action 执行：`commandActions[name](args)` 由 `useBuiltinCommands` 提供，逻辑不变。

## 兼容性

- 已在用且裸名唯一的插件命令，行为不变。
- 之前因命令名重名而装配失败的插件组合现在可以加载。
- Server 清单里 `review` 不再带 `pluginId: 'builtin-commands'`；Studio 此前不依赖该值。

## 测试

- `plugin-builtins`：action 元数据完整（名称、标题、描述、参数说明）；保留名集合。
- `server`：清单完整性与字段；保留名冲突（`review`、`compact`、`status`）插件照常加载并标记 `shadowed`；插件间同名两个都在、归属正确、限定名正确；`/plugins` 的 `shadowedCommands`；`/review` 内容不变；HTTP 契约夹具新增 `commands.json`，Studio 契约测试解析它。
- `studio`：清单只留认识的 action；选择器三种情况（内置、插件、同名冲突）；裸名解析（内置优先、唯一插件、多个同名提示、限定名调用）；`/compact`、`/status` 行为不变；插件面板提示。
- 界面自查：选择器三种情况的浅色与深色截图。
