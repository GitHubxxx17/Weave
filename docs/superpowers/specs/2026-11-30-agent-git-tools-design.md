# Agent 的 Git 工具设计

状态：实现中（PR A，`feat/agent-git-tools`）。本设计是 R10-03 Git 集成的第一部分；Studio Git 面板（PR B）与 `/review`（PR C）见各自的设计文档。

## 评审结论

### 来自任务说明（已定的产品决定）

1. **调用方式**：所有 Git 操作用不经过 shell 的子进程运行，工作目录固定为项目文件夹；复用 `run_command` 的环境变量过滤；有超时和输出上限；禁止交互。
2. **只读工具（不审批）**：`git_status`（分支、上游、领先落后、改动列表）、`git_diff`（工作区或暂存区，可指定路径与 stat）、`git_log`（最近 N 条，可指定路径）。
3. **写工具**：`git_commit`（`message`，可选 `paths`；给了 `paths` 只暂存这些路径，路径必须在工作区内；没给就暂存全部改动）、`git_create_branch`（新建并切换）、`git_switch_branch`（切换已有分支，工作区有未提交改动时拒绝）。
   - 在 ask 和 trust 模式下都要审批，只有 yolo 不审批。原因：`git commit` 与 `git checkout` 会执行仓库里的 Git 钩子，等于运行任意代码。这条写进工具描述、trust 模式提示词和运行权限设置页。
   - 禁止 `--amend`、`--no-verify`、`push`、`reset`、`rebase`、删除分支、修改 Git 配置；拒绝以 `-` 开头的分支名和路径。
   - 审批卡片显示将要提交的文件列表与提交信息；分支名。
4. 不做推送和 PR（后续项，见末尾）。

### 本 PR 的取舍

| 取舍 | 理由 |
| --- | --- |
| 用 `spawn('git', args)` 而不是 `execFile` | `execFile` 不转发 `detached`，无法让 Git 在独立进程组运行。钩子的子进程会继续持有输出管道，超时后即使杀掉 Git 也等不到管道关闭。`spawn` 同样不经过 shell，满足"不经 shell"的要求；超时与取消时对整个进程组发 SIGKILL。 |
| 读命令 30 秒、会运行钩子的命令（commit、checkout）120 秒 | 任务说明建议 30 秒；lint-staged 等钩子常超过 30 秒，统一 30 秒会让正常提交失败。 |
| 输出上限 128 KB，超出截断并注明 | 与 `run_command` 的 28 KB 不同：diff 比命令输出更需要完整，但仍要受限，避免撑爆上下文。 |
| 固定配置 `-c core.fsmonitor=false -c core.pager=cat`、`--literal-pathspecs`、`--no-optional-locks` | 仓库自带的 `core.fsmonitor` 会在只读命令（`status`）里启动程序；`--literal-pathspecs` 让路径只当字面量，避免 `:(glob)` 等路径魔法；diff 另加 `--no-ext-diff --no-textconv`。钩子仍然运行，这是审批的理由。 |
| 丢弃环境里所有 `GIT_*` 变量，再设置 `GIT_TERMINAL_PROMPT=0`、`GIT_PAGER=cat`、`GIT_EDITOR=true`、`GIT_ASKPASS=true` | 继承的 `GIT_DIR`、`GIT_WORK_TREE`、`GIT_SSH_COMMAND` 等会把命令重定向到别处或执行程序。 |
| 提交时加 `--no-gpg-sign` | 签名需要 pinentry 之类的交互，工具不能交互。用户需要签名时自己在终端提交。 |
| `git_commit` 带 `paths` 时用 `git add -A -- <paths>` 再 `git commit -- <paths>` | `commit -- <paths>` 只提交列出的路径，不会带上暂存区里的其他文件。不带 `paths` 时 `git add -A -- .` 后提交整个暂存区。 |
| `git_commit` 的路径不接受绝对路径 | 与其它 Workspace 工具一致（`WorkspacePolicy` 拒绝绝对路径）。`..` 逃逸与以 `-` 开头的路径也拒绝，且不允许 `.`（要提交全部改动就省略 `paths`）。 |
| `git_switch_branch` 只对已跟踪文件的未提交改动拒绝，未跟踪文件不算 | 未跟踪文件不会被切换分支覆盖（Git 自己会在冲突时报错）；全部算脏会让正常切换过于频繁被拒。 |
| 分支名白名单 `^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$`，再用 `git check-ref-format --branch` 校验 | 先在本地排除选项和特殊字符，再用 Git 自己的规则兜底。 |
| 共享操作放在 `packages/runtime/src/git-operations.ts`，并从 Runtime 导出 | PR B 的 Studio Git 面板经 Server 调用同一套实现，保证同样不经 shell、同样的参数限制。 |

## 契约

- 新工具名与参数（均为 `additionalProperties: false`，多余参数被拒绝，所以没有 `amend`、`noVerify`、`args` 之类的口子）：
  - `git_status {}`
  - `git_diff { staged?: boolean, stat?: boolean, paths?: string[] }`
  - `git_log { limit?: 1..100（默认 20）, paths?: string[] }`
  - `git_commit { message: string, paths?: string[] }`
  - `git_create_branch { name: string }`
  - `git_switch_branch { name: string }`
- Approval operation：`git.commit`、`git.create_branch`、`git.switch_branch`，风险 `high`。`classifyApprovalRisk` 对这三个返回 `ask`（trust 模式也询问）。
- Approval `inputSummary`：
  - `git.commit`：`{ message, branch, allChanges, files: [{ path, status }], fileCount, filesTruncated, runsHooks: true }`
  - `git.create_branch`、`git.switch_branch`：`{ name, fromBranch, runsHooks: true }`
- 错误：`GitOperationError`，`code` 为 `git-not-repository`、`git-unavailable`、`git-invalid-argument`、`git-nothing-to-commit`、`git-dirty-worktree`、`git-branch-not-found`、`git-branch-exists`、`git-timeout`、`git-command-failed`。模型看到的是 `code: message`。
- Server：`agent-kernel.ts` 在有 Workspace 时与 `run_command` 一起注册这六个工具，使用同一个 `commandEnvironment`。
- Studio：审批卡片新增 Git 提交、Git 分支两种展开内容；运行权限设置页补充说明。不涉及新的 HTTP 路由或 preload 桥。

## 已知局限

- 钩子可以运行任意代码，工具无法限制；这正是写工具在 trust 模式下仍要审批的原因。
- 项目文件夹是仓库子目录时，状态里的路径相对于仓库根，提交时 `paths` 相对于项目文件夹。常见情形（项目文件夹即仓库根）两者一致。
- 不处理合并中、变基中的仓库；Git 的报错原样返回给模型。

## 后续项（本轮不做）

- 推送与创建 PR：需要网络和用户的 GitHub 凭据，单独设计。
- 子任务 worktree。
