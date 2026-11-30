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

决定 5 与服务端接口，写入在 PR B 开发时补充于本节。
