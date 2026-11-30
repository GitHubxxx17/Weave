# 会话内容搜索设计

日期：2026-11-30
状态：实现中（PR `feat/session-content-search`）

## 评审结论

### 来自任务说明（已定产品决定）

1. 范围：会话标题、用户消息、Agent 回复正文。不搜工具结果、思考内容、文件快照。已删除会话不搜；已归档会话搜，结果标“已归档”。
2. 实现：优先用 SQLite FTS5 建派生索引（先确认驱动支持 FTS5，写最小验证）；它是派生数据，可随时从事件重建，不违反“事件只追加”。中文用 `trigram` 分词器（可用时），说明 2 个字以内查询的处理。不支持 FTS5 时退回有上限的扫描并写清性能边界。不新增依赖。
3. 索引维护：新消息写入后增量更新；启动时发现索引落后于事件时补齐（后台，不阻塞启动）；删除会话时从索引移除。
4. 接口：`GET /search/sessions?q=&projectId=&limit=`，返回会话、命中的消息 id、带高亮标记的片段（前后各约 40 字）。查询长度上限、结果上限、超时。
5. Studio：左侧搜索框保持标题即时筛选；输入满 2 个字后（防抖 300 ms）再请求内容搜索，在会话列表下方显示“内容匹配”分组（片段带高亮）；点击打开会话并滚动到命中的消息、短暂高亮。`⌘K` 打开搜索的行为保留。
6. 片段里的用户内容必须当纯文本渲染；高亮用结构化区间而不是 HTML 字符串。

### 实现中的取舍

| 决定 | 理由 |
| ---- | ---- |
| 已归档会话的命中：点击后进入“归档”页并提示先恢复 | 与历史页（#177）一致，归档页没有会话查看器。 |
| FTS5 在本机已验证可用（Node 24 内置 SQLite 3.50，`trigram` 可用）。索引由 Session Store 在 `append` 的同一事务里增量维护 | 同事务保证“消息写入即可搜”，不需要在 Server 层再挂事件监听。索引更新放在 `SAVEPOINT` 内，失败只回滚索引并把该会话标为落后，不会让追加失败；下次启动补齐。 |
| 索引表只存可搜索文本与定位列，不存 turnId | turnId 由查询时的会话投影（带缓存）补出，避免为索引再解析 turn 关联。 |
| 迁移 `user_version` 2 → 3：创建 `session_search`（FTS5）与 `session_search_state`。FTS5 不可用时迁移不失败；每次打开都会重试创建 | 迁移非破坏、可重复；老库升级后由后台补齐回填。 |
| 少于 3 个字符的查询（2 个字）：不走 FTS5（trigram 至少需要 3 个字符），改为对最新 20000 条索引文本做有上限的 `LIKE` 扫描 | 用户要求满 2 个字就搜；扫描有固定上限，耗时与库大小无关。更早的文本在 2 个字查询里不可见，输入第 3 个字后恢复完整。 |
| 片段与高亮在 Server 端用 JS 计算：以 UTF-16 偏移返回 `ranges` | 不使用 FTS5 `snippet()`（它输出带标记的字符串）。Studio 把片段当纯文本切片渲染，没有 HTML 注入面。 |
| 超时：Server 在补全阶段每个会话检查一次截止时间（默认 2 s），超过则返回已有结果并带 `truncated: true` | `node:sqlite` 是同步调用，无法中途中断单条查询；单条查询的上限靠结果数、扫描窗口和查询长度限制。 |
| 排序：按命中文本的写入先后（新的在前）分组到会话，每个会话最多 3 条命中 | trigram 无有意义的相关度；最近的对话通常最相关。 |
| 不支持 FTS5 时退回扫描：只读最新 5000 条 `message.created` 事件与最新 2000 条标题事件（用 `payload_json LIKE` 预过滤，再在 JS 里验证） | 性能边界：与库大小无关，代价是更早的内容搜不到。该模式下响应 `mode: "scan"`。 |

## 契约变化

### HTTP

`GET /search/sessions?q=&projectId=&limit=`（只读；全局本地准入守卫覆盖）：

| 参数 | 说明 |
| ---- | ---- |
| `q` | 必填，去掉首尾空白后 2–100 个字符（按码点） |
| `projectId` | 可选；项目不存在返回 404 |
| `limit` | 1–50 个会话，默认 20 |

响应：

```json
{
  "query": "缓存",
  "mode": "fts5",
  "truncated": false,
  "results": [
    {
      "sessionId": "…", "projectId": "…", "projectName": "…",
      "sessionTitle": "…", "archived": false,
      "hits": [
        {
          "kind": "user", "messageId": "…", "turnId": "…",
          "snippet": { "text": "…片段…", "ranges": [{ "start": 3, "end": 5 }],
                       "leadingEllipsis": true, "trailingEllipsis": false }
        }
      ]
    }
  ]
}
```

`kind` 为 `title`、`user` 或 `assistant`；`title` 命中没有 `messageId`/`turnId`。`turnId` 在投影里找不到对应消息时省略。
错误：`400 session-search-invalid-query`，`404 workspace-project-not-found`，`503 session-search-unavailable`（Store 不提供搜索）。

### Session 包

`SessionEventStore` 新增可选成员 `searchIndex?: SessionSearchIndex`：`mode`（`fts5` 或 `scan`）、`search({ text, sessionIds, limit })`、`catchUp()`。
SQLite Store 在 `append` 内增量维护；内存 Store 提供扫描实现。`observeTurns` 包装 Store 时转发。

### SQLite 迁移（`user_version` 2 → 3）

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS session_search USING fts5(
  text, session_id UNINDEXED, kind UNINDEXED, message_id UNINDEXED, tokenize = 'trigram');
CREATE TABLE IF NOT EXISTS session_search_state (
  session_id TEXT PRIMARY KEY, indexed_sequence INTEGER NOT NULL);
```

事件表不变。索引可整体丢弃后由 `catchUp()` 从事件重建。升级测试使用一份由上一版本（`user_version = 2`，只有事件表和 PR #177 的索引）创建且含消息的数据库。

### Studio

`features/search/`（Zod 校验响应、防抖 Hook、竞态保护）；`SessionRail` 在项目树下方渲染“内容匹配”分组；`ConversationTarget` 增加可选 `highlight`，`reveal` 成功后给该行加 1.8 s 的高亮动画。

## 测试

- Session：FTS5 可用性检测、增量写入、补齐、删除移除、中文（≥3 字与 2 字）、扫描降级、迁移升级。
- Server：接口上限、项目过滤、归档与删除、片段 40 字窗口与区间、高亮转义（含 `<script>`/HTML 字符作为纯文本）、守卫、契约夹具。
- Studio：防抖、分组展示、纯文本渲染、跳转与高亮、归档提示。

## 不做

工具结果与文件内容检索、搜索语法（AND/OR/引号）、搜索结果导出。
