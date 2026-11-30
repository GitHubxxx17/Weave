# 子任务独立 Git worktree 设计

日期：2026-11-30。状态：实施中。分两个 PR：A（`feat/task-worktree-isolation`，隔离）与 B（`feat/apply-task-changes`，合回与丢弃）。本文先记录跨包合同，两个 PR 共用。

## 评审结论

来自任务说明（已定的产品决定，照抄）：

1. `agent_spawn` 新增参数 `isolation: 'shared' | 'worktree'`，默认 `shared`，现有行为不变。只在 `access: 'workspace'` 时有效。工具描述告诉模型：并行派发多个会改文件的子任务时用 `worktree`。项目文件夹不是 Git 仓库或没有任何提交时 `worktree` 直接报错，不自动退回。
2. worktree 放在数据目录下 `<dataDir>/worktrees/<projectId>/<taskId>`，不放进项目文件夹。从父会话项目当前 `HEAD` 建新分支 `weave/task-<短 id>`。父工作区未提交的改动不会带过去，工具描述和任务卡片都写明。
3. 子任务的工作区工具、`run_command` 工作目录、Git 工具都指向该 worktree；任务卡片标"独立工作区"。写入安全规则（工作区边界、敏感路径、密钥文件）照常适用于 worktree 路径。
4. 子任务结束后不自动提交。改动留在 worktree 里，结果附改动文件列表与 `diff --stat`。
5. （PR B）`agent_apply_task_changes`、`agent_discard_task_changes`、Studio 任务面板的"应用到项目""丢弃"，以及三个服务端接口。
6. 应用成功或丢弃后删除 worktree 与分支；根会话删除时清理其下所有 worktree；启动时清理没有对应任务的残留；每个项目同时最多 8 个 worktree，超出时 `agent_spawn` 报错；数据存储页列出 worktree 目录及占用。

本设计自己的取舍：

- **`isolation` 在输入里可选且无默认值**。Zod 默认值会进入 `requestDigest`，让已持久化的旧任务在重放和恢复时摘要对不上。`shared` 在摘要和持久化事实里都视为未设置，只有 `worktree` 被记录，旧任务和新 `shared` 任务字节级相同。
- **持久化**：`agent.task.accepted` 载荷新增可选字段 `isolation: 'worktree'`，投影 `SessionAgentTask` 和任务视图 `AgentTaskView` 同步新增。旧事件不需要迁移。
- **`worktree` 必须配 `access: 'workspace'`**，在输入 schema 校验。
- **工作区权威仍是项目文件夹绑定**。`ProjectFolderBinding` 继续负责项目关系、文件夹修订和根身份检查，worktree 只替换解析出的 `WorkspacePolicy.root`。项目文件夹被改动或替换时，worktree 子任务和共享子任务一样被撤销。
- **项目文件夹是仓库子目录时**，子任务的工作区根是 worktree 内对应的同名子目录（`git rev-parse --show-prefix`），与父任务看到的相对结构一致。
- **不运行用户的 Git 钩子**：创建 worktree 时用 `-c core.hooksPath=<空设备>`，`git add -N`（用来把新文件算进 diff）不触发钩子。
- **改动统计**：对 worktree 先 `git add -N .`（只在 worktree 自己的索引里记录新文件，不暂存内容），再对启动提交做 `git diff --name-status` 与 `--stat`。对启动提交比较，子任务自己提交过的内容也算在内。
- **错误提示**：Tool Pipeline 不向模型透出工具抛出的消息，所以 `agent_spawn` 在 worktree 不可用时返回 `{ error: { code: 'agent-task-isolation-unavailable', message } }` 结果而不是抛错。HTTP 层映射为 409。
- **记录文件**：每个 worktree 旁有 `<taskId>.json`（根会话、项目、仓库根、子目录、分支、起点提交）。清理与 PR B 的合回都依赖它，记录用先写临时文件再改名的方式落盘。
- **项目检索**对 worktree 子任务仍指向项目文件夹的索引（只读，且内容来自同一仓库）。子任务看到的是已有索引，不含自己的未提交改动。这是已知限制。
- **任务启动失败**：`AgentTaskReservation` 新增可选 `abandon()`，在任务未被接受时删除刚建的 worktree。接受之后失败的残留由启动清理回收。

## 合同变化

| 层 | 变化 |
| --- | --- |
| 工具 `agent_spawn` | 新参数 `isolation`；worktree 不可用时返回 `error` 结果；描述更新 |
| 工具 `agent_status` / `agent_wait` / `agent_spawn` 结果 | 已结束的 worktree 任务附 `worktrees: [{ taskId, branch, files, filesTruncated, diffStat }]`（每次最多 4 个任务，文件最多 50 个，统计最多 4 KB） |
| 会话事件 `agent.task.accepted` | 可选字段 `isolation: 'worktree'` |
| 任务视图 | 可选字段 `isolation: 'worktree'`，Studio 镜像 schema 同步 |
| Runtime | `AgentTaskHost.reserve` 输入新增 `isolation`；新增 `AgentTaskIsolationError`、错误码 `agent-task-isolation-unavailable`；导出 `runGit` |
| Server | 新增 `task-worktrees.ts`；`createAgentTaskWorkspaceBindings.derive` 新增 `worktreeRoot`；`createSessionService` 新增 `onDeleted`；存储页新增位置 `taskWorktrees` |
| HTTP | PR A 无新路由；PR B 新增三个路由（见 PR B 一节） |

## PR A 范围

决定 1–4 与 6。包括：`isolation` 参数与持久化、worktree 创建与限额、子任务工作区指向 worktree、结果里的改动列表与统计、会话删除与启动清理、存储页位置、任务卡片"独立工作区"标记与说明。

## PR B 范围

决定 5 与服务端接口（7）。PR A 已合并，本节是 PR B 的合同与取舍。

### 评审结论（PR B）

来自任务说明：

- 工具 `agent_apply_task_changes(taskId)` 把 worktree 相对其起点的改动（含新增和删除的文件）应用到项目文件夹；有冲突时不写入，返回冲突文件列表。它是写操作：`ask` 审批，`trust` 与 `yolo` 自动；只要目标里有敏感路径，`trust` 下也按 #163 的规则要求审批。应用前给原文件做快照，让"撤销本轮"能撤回。
- 工具 `agent_discard_task_changes(taskId)` 删除该 worktree 和分支。
- Studio 任务面板对 worktree 子任务显示改动列表（点开看 Diff）和"应用到项目""丢弃"两个按钮。用户点按钮是本人操作，不走 Agent 审批，冲突处理相同。
- 应用成功或丢弃后删除 worktree 和分支。
- 路由：`GET /sessions/:sessionId/tasks/:taskId/changes`、`POST .../apply`、`POST .../discard`；受全局本地准入守卫覆盖；Server 开放局域网时写接口只允许本机。

自己的取舍：

- **补丁与"等价做法"**：对启动提交生成 `git diff --binary --full-index --no-renames`（限定在项目文件夹对应的子目录），先 `git apply --check`，通过后才 `git apply`。没有用 `--3way`：它会改项目的暂存区并在冲突时写入冲突标记，与"有冲突时不写入"矛盾。代价是只在改动与项目当前内容能直接对上时才应用，项目里相邻位置的未提交修改不算冲突，同一处的修改算冲突。应用不暂存、不提交。
- **冲突文件列表**来自 `git apply --check` 的错误输出，路径换算成相对项目文件夹。没有解析出路径时，列出补丁涉及的全部文件。冲突时 worktree 保留，改动不会丢。
- **拒绝的改动**：符号链接与子模块（模式 `120000`/`160000`）、`.git` 内部路径、超过 32 MB 的补丁。拒绝时不写入任何文件。
- **应用与丢弃要求任务已结束**（任意终态），避免和还在写入的子任务竞争。
- **撤销**：工具方式的应用，在写入前给每个文件写 `workspace.file-write-intent`（持久屏障），为 UTF-8 文本且不超过 1 MB 的原文件写 `workspace.file-snapshot`，写入后写 `workspace.file-write` 结果。新增与修改的文本文件可由"撤销本轮"撤回。**删除的文件和二进制/超大文件不能撤销**：结果事件标 `failed/unavailable`，原因 `apply-deleted-file`、`apply-uncapturable-file`，撤销时显示为不可撤销。现有撤销只保存文本快照，不支持恢复被删除的文件，本 PR 不扩展它。用户在 Studio 点按钮的应用没有 Turn，不记录快照。冲突被拒时不写任何事件。
- **审批**：`agent_apply_task_changes` 的操作名 `task.apply_changes`，在风险分类里按例行写入处理（`trust` 自动）；`asksInTrust` 检查补丁涉及的每个项目相对路径是否敏感（沿用 `isSensitiveWritePath`），读不出路径时也询问。`agent_discard_task_changes`（`task.discard_changes`）不可恢复，按未知操作处理，`trust` 下也询问，`yolo` 自动。审批摘要列出文件和 `diff --stat`。
- **只有根 Agent 能用**：两个工具名加入子任务不可获得的工具集（与 `agent_spawn` 等同），并要求一次真实的根调用。
- **工具返回结果而不是抛错**：冲突返回 `{status:'conflict', conflicts}`，其它拒绝返回 `{status:'error', code, message}`，因为 Tool Pipeline 不向模型透出抛出的消息。
- **接口细节**：`GET .../changes` 返回文件列表、分支、`diff --stat`；加 `?path=<文件>` 返回该文件的 Diff（最多 256 KB，超出标记 `truncated`）。`POST .../apply` 与 `.../discard` 的请求体必须是 `{}`。会话参数可以是根会话或其子会话，沿用 `resolveAgentTaskRoot` 校验同项目归属。错误：404 找不到或不属于该会话，409 未结束或冲突（附 `conflicts`），422 不支持的改动，403 非本机写入（`task-changes-local-only`）。
- **并发**：应用在项目文件夹的工作区互斥锁内进行，与写文件工具互斥。

### 合同变化（PR B）

| 层 | 变化 |
| --- | --- |
| 工具 | 新增 `agent_apply_task_changes`、`agent_discard_task_changes`（参数 `taskId`），子任务不可获得 |
| 审批 | 新操作 `task.apply_changes`（trust 自动，敏感路径询问）、`task.discard_changes`（trust 询问） |
| HTTP | `GET /sessions/:sessionId/tasks/:taskId/changes[?path=]`、`POST .../apply`、`POST .../discard` |
| 会话事件 | 无新类型；工具方式的应用写 `workspace.file-write-intent`、`workspace.file-snapshot`、`workspace.file-write` |
| Studio | 任务卡片对已结束的 worktree 子任务显示改动列表、Diff、"应用到项目"和"丢弃" |
