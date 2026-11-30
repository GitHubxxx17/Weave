# `/review` 审查命令设计

状态：实现中（PR C，`feat/review-command`）。R10-03 Git 集成的第三部分，依赖 PR #176 的 `git_status`、`git_diff` 工具。

## 评审结论

### 来自任务说明（已定的产品决定）

1. `/review` 是内置提示词命令。如果 main 上还没有内置命令机制（R10-01 正在做），就由 `plugin-builtins` 以插件命令的方式贡献，不自己再造一套。
2. 展开后的提示词要求 Agent：用 `git_status`、`git_diff` 查看当前改动，按"正确性、安全、可维护性、测试"给出审查意见，只读、不修改文件。

### 本 PR 的取舍

| 取舍 | 理由 |
| --- | --- |
| 确认 main 上没有内置命令机制，用 `plugin-builtins` 的插件命令贡献 | 核对过 main（`dbe1d9d`）：Studio 的 `/` 命令全部来自 `GET /commands`，该列表由插件通过 `weave.commands` 扩展点贡献；没有 Server 或 Studio 内置命令表。因此新增内置插件 `builtin-commands`（`packages/plugin-builtins/src/builtin-commands.ts`），Server 在组装 Kernel 时把它和其他内置 owner 一起注册。R10-01 如果之后引入内置命令机制，只需把 `reviewCommand` 移过去。 |
| 内置插件在其他插件之前注册 | 命令名属于先注册的插件，第二个贡献同名命令的插件会让组装失败（既有规则）。这样 `/review` 始终属于 Weave，不会被用户插件占用；用户插件若也声明 `review`，会得到明确的"已属于 builtin-commands"错误。 |
| 只读靠提示词约束，不加工具限制 | 命令是声明式提示词模板，不运行代码，也不改变本轮的工具集；Agent 仍有自己的权限模式和审批。提示词明确禁止修改文件、提交、切换分支，并且不提及任何写工具。`git_commit` 等写工具即使被模型调用，也会按权限模式要求用户审批。 |
| 提示词用中文，写明三个步骤和四个方面，要求每条意见带文件位置、问题、建议并按严重程度排序 | 与产品语言一致；步骤让模型先看 `git_status` 再看 `git_diff`（含已暂存的改动和大改动时的 `stat`），避免凭印象审查。 |
| 非 Git 仓库时让模型直接告诉用户 | `git_status` 会返回 `git-not-repository`，不需要额外判断。 |
| 提供 `$ARGUMENTS` 作为"额外要求" | 沿用命令的参数机制，例如 `/review 重点看并发问题`；不输入参数时该行以空结尾，不影响审查。 |

## 契约

- 新内置插件 `builtin-commands`（origin `builtin`，capability `command`），贡献一条命令：`name: review`、`title: 审查当前改动`、`prompt` 为上述模板（含 `$ARGUMENTS`）。
- `GET /commands` 在没有其他插件时也会返回 `review`，`pluginId` 为 `builtin-commands`；`GET /plugins` 多出一个 builtin 条目。
- `plugin-builtins` 新导出 `builtinCommandsPlugin`、`reviewCommand`、`reviewCommandPrompt`。
- 不新增 HTTP 路由、事件类型或 preload 桥。Studio 不需要改动：命令选择器和展开逻辑已经按 `GET /commands` 工作。

## 兼容性

已有的用户插件如果贡献了名为 `review` 的命令，现在会因命令名冲突而装配失败（与两个用户插件同名时的行为一致）。这是保留 `/review` 的代价；错误信息指明冲突的两方。仓库内的测试里曾用 `review` 作示例命令名，已改为 `inspect`。

## 后续项

- 审查指定提交或分支之间的差异（需要新的只读 Git 工具，例如 `git_show`）。
- 如果 R10-01 引入内置命令机制，迁移到该机制。
