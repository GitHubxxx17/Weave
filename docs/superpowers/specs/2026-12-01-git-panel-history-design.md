# Git 面板显示提交历史设计

状态：实现中（`feat/git-panel-history`）。接续 Studio Git 面板（`2026-11-30-studio-git-panel-design.md`，PR #179）。

## 评审结论

### 来自任务说明（已定的产品决定）

1. 面板新增"提交"列表：每行短 SHA（等宽）、提交说明（一行省略，悬停全文）、作者 · 相对时间（刚刚 / N分钟 / N小时 / N天 / 日期），`refs`（HEAD、本地分支、远程分支、标签）显示为小标记，HEAD 那条加粗并标"HEAD"。
2. 先加载 50 条，滚动到底自动加载更多，直到没有更多。
3. 点击一条提交在列表内展开其改动文件（新增/修改/删除/重命名）；点文件打开该提交的单文件 Diff（复用 `CapturedFileDiffView`）；再点收起。
4. 顶部：仓库文件夹路径（最后一级加粗）+"项目"标记；下一行分支、上游与领先/落后、状态标记（"干净"或"N 个改动"）、刷新按钮。
5. 工作区干净时不显示"改动文件"区和提交输入框；有改动时才显示（行为与现在相同）。"新建分支"收进顶部小按钮菜单，不再常驻。
6. 提交、新建分支、Agent 运行结束后自动刷新列表。
7. Runtime 只增加只读函数，复用 `runGit`（不经 shell、环境过滤、超时、输出上限）；`sha` 严格校验后再用 `rev-parse --verify` 确认存在。
8. Server 三条只读路由，Zod 校验，受全局本地准入守卫覆盖；非仓库与 `/git/status` 一致返回 `{ isRepository: false }`。
9. 样式只用 `:root` 变量，新增文字/底色配对加入对比度测试。

### 本 PR 的取舍

| 取舍 | 理由 |
| --- | --- |
| 日志范围是 `HEAD` 可达的提交，不含其它分支独有的提交 | 与 Codex 面板一致；列出所有分支会让当前分支的历史被打断。 |
| `hasMore` 由 Server 通过多取 1 条得出 | 客户端不必猜测，也不需要总数（`git rev-list --count` 在大仓库较慢）。 |
| 字段分隔用 `%x1f`，记录分隔用 `%x1e`；若提交说明里仍含分隔符，取前 2 个、后 4 个固定字段，中间并回提交说明 | 保证特殊字符与换行不会错位；`%s` 本身把换行折叠为空格。 |
| 输出被截断时丢弃最后一条不完整的记录 | `limit` 最大 200，单条很小，正常不会触发；触发时宁可少一条也不返回残缺数据。 |
| 提交的文件列表与内容读取使用 `diff-tree --relative` 与 `sha:./path` | 与现有 `readGitBaseContent` 一致：路径相对项目文件夹，项目是仓库子目录时不会错位，且只列出项目文件夹内的文件。 |
| 合并提交与第一个父提交比较；首个提交用 `--root`（空树） | 任务说明；`--root` 比硬编码空树 id 更能兼容 SHA-256 仓库。 |
| 文件列表最多 1000 项，超出标 `truncated` | 避免超大提交把面板卡住。 |
| 单文件内容每侧最多 1 MiB，超出返回 `truncated: true`，Studio 提示 Diff 不完整 | 复用输出上限机制，不把大文件整个送到浏览器。 |
| 不存在的提交返回新错误码 `git-commit-not-found`（404）；非法 `sha` 为 `git-invalid-argument`（400） | 区分"格式错"和"不存在"。 |
| 3 条路由不限本机访问 | 与 `status` 一致：只读、只返回项目内容摘要；写接口才限回环地址。 |
| "新建分支"用顶部"⋯"菜单打开的行内表单 | 干净时去掉常驻一行。 |
| 相对时间在 Studio 本地按浏览器时钟计算，列表不轮询 | 刷新或重新打开面板时更新；避免无谓定时器。 |

## 契约

### Runtime（`@weave/runtime`，只读）

- `readGitCommits(options, { limit?, skip? }): Promise<GitCommit[]>` 与 `readGitCommitPage(...)`（多取 1 条得出 `hasMore`）；`limit` 默认 50、最大 200，`skip` 为非负整数。`GitCommit = { sha, shortSha, subject, authorName, authorEmail, authoredAt (ISO 8601 UTC), refs: { name, kind: 'head' | 'branch' | 'remote' | 'tag' }[] }`。`refs` 来自 `%D`（`--decorate=full`）：`HEAD`、本地分支、远程分支（`origin/main`）、标签（`v1`）；`origin/HEAD` 只是远程默认分支的别名，不列出。没有提交时返回 `[]`。
- **与任务说明的差异**：任务说明写 `refs: string[]`。实现改为带 `kind` 的对象，原因：短名下无法区分本地分支 `feat/x` 与远程分支 `fork/x`，面板需要给远程和标签不同样式。
- `readGitCommitFiles(options, sha): Promise<{ files: GitCommitFile[]; truncated: boolean }>`；`GitCommitFile = { status: 'A'|'M'|'D'|'R'|'C'|'T', path, originalPath? }`。
- `readGitCommitFileContents(options, sha, path, originalPath?): Promise<{ oldContent: string | null; newContent: string | null; truncated: boolean }>`；路径经 `normalizeGitPaths` 与工作区路径校验，任一侧不存在为 `null`；重命名时 `originalPath` 指父提交里的旧路径，否则旧侧会显示为不存在、整份文件按新增显示（界面自查发现）。
- 新错误码 `git-commit-not-found`。

### Server

- `GET /projects/:projectId/git/log?limit=<1..200,默认50>&skip=<>=0,默认0>` → `200`（未知查询参数、越界值返回 `400 invalid-request`）：
  - 非仓库：`{ isRepository: false }`
  - 仓库：`{ isRepository: true, commits: GitCommit[], hasMore: boolean }`
- `GET /projects/:projectId/git/commits/:sha` → `{ isRepository: false }` 或 `{ isRepository: true, files: GitCommitFile[], truncated: boolean }`
- `GET /projects/:projectId/git/commits/:sha/file?path=<项目相对路径>[&oldPath=<父提交中的路径>]` → `{ isRepository: true, path, oldContent: string | null, newContent: string | null, truncated: boolean }`（非仓库为 `{ isRepository: false }`）
- 错误沿用 `{ error: { code, message } }`：`invalid-request`、`git-invalid-argument` 400；`git-commit-not-found` 404；其余同 `status`。
- 契约夹具 `test/fixtures/http-contract/git-log.json` 由真实 Server 生成，Studio `http-contract.test.ts` 用真实客户端解析。

### Studio

- `git-api.ts` 新增 `fetchGitLog`、`fetchGitCommitFiles`、`fetchGitCommitFileContents`，响应用 Zod 解析。
- `GitPanel` 的刷新（`revision`）同时刷新状态与日志；提交、新建分支、Agent 运行结束都走同一个 `refresh`。
- 新增 `git-history.tsx`（列表、展开、加载更多、相对时间），`git-panel.tsx` 只做接线与顶部/改动区布局，减少与并行任务的冲突面。

## 已知局限

- 不显示其它分支独有的提交；不提供搜索、按文件过滤、图形化分支线。
- 二进制文件的提交 Diff 按文本显示（与现有单文件 Diff 相同）。
- 项目文件夹是仓库子目录时只显示该文件夹内的文件改动。
