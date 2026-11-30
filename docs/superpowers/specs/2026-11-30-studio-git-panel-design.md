# Studio Git 面板设计

状态：实现中（PR B，`feat/studio-git-panel`）。R10-03 Git 集成的第二部分。Agent 的 Git 工具见 `2026-11-30-agent-git-tools-design.md`（已合并，PR #176），本设计复用它导出的 Runtime Git 操作。

## 评审结论

### 来自任务说明（已定的产品决定）

1. Studio 右侧面板新增一个可添加的面板类型（参照 `panel-registry.tsx`）。
2. 面板显示：当前分支、上游与领先落后、改动文件列表（点击打开现有单文件 Diff）、提交信息输入框与"提交"按钮（勾选要提交的文件，默认全选）、新建分支。
3. 用户在面板里的操作是用户本人发起的，不走 Agent 审批；同样不经过 shell，同样禁止 `--amend`、`--no-verify`、`push`、`reset`、`rebase`、删除分支、修改 Git 配置，同样拒绝以 `-` 开头的分支名和路径。
4. 非 Git 仓库或没有项目文件夹时显示说明。
5. Server 接口：`GET /projects/:projectId/git/status`、`POST /projects/:projectId/git/commit`、`POST /projects/:projectId/git/branches`（新建并切换）。
6. 写接口必须被全局本地准入守卫覆盖；Server 用 `--host` 开放局域网时，Git 写接口只允许本机访问（参照 `storage-api.ts` 的 `storage-local-only`）。
7. 不做推送和 PR。

### 本 PR 的取舍

| 取舍 | 理由 |
| --- | --- |
| 面板不默认固定，通过"添加面板"菜单打开 | 任务说明要求"可添加的面板类型"；不打开就不会请求 Git。 |
| 路由处理器只做校验和映射，Git 逻辑全部调用 Runtime 的 `readGitStatus`、`commitGit`、`createGitBranch` | AGENTS.md：HTTP 处理器保持精简，行为放在 Runtime；与 Agent 工具共用同一套校验与环境过滤，两边限制不会漂移。 |
| 非 Git 仓库时 `GET status` 返回 `200 { isRepository: false }`，不返回错误 | 这是正常的项目状态而不是故障；面板据此显示说明。没有项目文件夹仍沿用文件路由的 `409 project-folder-unset`。 |
| 只有写接口限制本机，`status` 不限 | 任务说明只要求写接口；`status` 与已有 `file-diff`、`context-availability` 一样只返回项目内容的摘要。 |
| 判断"本机"用 TCP 对端地址是否为回环地址（复用 `isLoopbackAddress`），取不到地址时拒绝 | 与存储接口相同。错误码 `git-local-only`（403）。 |
| 请求体用 `strictObject`：`commit` 只接受 `message` 与可选 `paths`，`branches` 只接受 `name` | 未知字段（`amend`、`noVerify` 等）直接 400，不留透传参数的口子。 |
| 面板提交时发送勾选文件的路径；重命名同时发送旧路径 | `git commit -- <paths>` 只提交列出的路径，重命名的删除一侧在旧路径上，漏掉会提交出半个重命名。 |
| `commitGit` 带 `paths` 时只对工作区里仍有差异的路径执行 `git add` | 界面自查发现：已用 `git rm` 暂存的删除，路径在工作区和索引里都不存在，`git add -- <path>` 会报 pathspec 不匹配导致整个提交失败。这也修正了 PR #176 中 Agent 工具的同一缺陷，并补了测试。 |
| 点击文件名复用 `FileDiffView`（懒加载） | 与文件树的"改动"视图一致，不新增 diff 组件。已删除的文件没有当前内容，diff 会显示加载错误，这是现有单文件 Diff 的限制。 |
| Agent 运行结束后自动刷新一次；其余靠刷新按钮 | Agent 可能改了文件或提交；不做轮询，避免无谓的 `git status`。 |
| 样式只用 `:root` 里已有的颜色变量，没有新增颜色 | `color-tokens` 守护测试要求。 |

## 契约

- `GET /projects/:projectId/git/status` → `200`：
  - 非仓库：`{ isRepository: false }`
  - 仓库：`{ isRepository: true, branch: string | null, head: string | null, upstream: string | null, ahead: number, behind: number, entries: [{ path, originalPath?, index, workTree, kind: 'changed' | 'untracked' | 'conflicted' }] }`。`path` 相对仓库根；`index`、`workTree` 是 Git porcelain v2 的状态字母（`.` 表示无变化，`?` 表示未跟踪）。
- `POST /projects/:projectId/git/commit`，body `{ message: string(1..10000), paths?: string[](1..200) }` → `200 { commit, summary, branch }`。不带 `paths` 时提交项目文件夹下的全部改动。
- `POST /projects/:projectId/git/branches`，body `{ name: string }` → `200 { branch }`。
- 错误体沿用 `{ error: { code, message } }`：`invalid-request`、`git-invalid-argument` 400；`git-local-only` 403；`workspace-project-not-found`、`git-branch-not-found` 404；`project-folder-unset`、`git-not-repository`、`git-nothing-to-commit`、`git-dirty-worktree`、`git-branch-exists` 409；`git-command-failed`（例如钩子拒绝）422；`git-unavailable` 503；`git-timeout` 504。
- 全局守卫（`registerLocalRequestGuard`）已覆盖 `/projects/*`：伪造 Host/Origin 返回 403，非 JSON 请求体返回 415；`local-request-guard.test.ts` 补充了这三条路由。
- Runtime 新导出 `cachedLoginShellEnvironment`，Server 默认用登录 shell 环境运行 Git（与 `run_command` 一致，保证 Finder 启动的桌面应用能找到 `git`）。`AppOptions` 新增 `gitEnvironment`、`gitRemoteAddress`（测试用）。
- HTTP 契约测试：`test/fixtures/http-contract/git.json` 由真实 Server 生成，Studio 的 `http-contract.test.ts` 用真实客户端解析。

## 已知局限

- 写操作会运行仓库的 Git 钩子，面板的提交区域有提示。用户本人发起，所以不审批。
- 项目文件夹是仓库子目录时，状态路径相对于仓库根，而提交的路径按项目文件夹解析，不一致时提交会因路径不匹配而失败（不会提交错文件）。常见情形（项目文件夹即仓库根）不受影响。
- 不显示分支列表，也不切换已有分支（任务说明只要求新建分支）。

## 后续项（本轮不做）

推送、创建 PR、合并与变基、冲突解决界面。
