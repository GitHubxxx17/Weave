# MCP 远程连接（Streamable HTTP）设计

状态：已实现（2026-11-30）。对应任务 R10-08 的 PR A；资源（PR B）与提示词命令（PR C）另有设计文档。

## 评审结论

### 来自任务说明（已定的产品决定）

1. 新增传输 `transport: 'http'`（Streamable HTTP）。旧的 HTTP+SSE 传输不支持。配置项为 `url` 与请求头。
2. 地址必须是 `https://`；`http://` 只允许回环地址（`localhost`、`127.0.0.1`、`::1`）。不跟随跨源重定向。连接与单次调用有超时，响应体有大小上限（沿用 `limits.ts` 的思路）。
3. 请求头里的密钥与 stdio 环境变量密钥用同一套处理：值不写日志、不进只追加授权记录的明文、不出现在 `GET /mcp` 响应里。
4. 信任摘要覆盖传输类型、规范化后的 URL、请求头名称和各值的哈希；任一变化后状态变"已变更"，需要重新信任。远程服务的工具一律按现有 MCP 工具处理（高风险审批），结果同样标注第三方、不可信。
5. MCP 对话框可选"本地进程 / 远程地址"；列表里远程服务显示主机名。
6. 不做 OAuth 登录；需要认证的服务现在只能用固定令牌请求头（后续项）。
7. `@modelcontextprotocol/client` 2.4.0 主入口已导出 `StreamableHTTPClientTransport`，不新增依赖（已确认）。

### 本文的取舍与和任务说明的差异

- **请求头值不保存，只保存宿主环境变量引用（与 stdio `env` 同构）**。任务说明写"对话框请求头的值用密码框"，但代码里没有可存放明文密钥且不进只追加授权记录的存储；"和 stdio 环境变量用同一套处理方式"正是 `{ fromHostEnv: 变量名 }`。因此对话框填写"请求头名称 + 宿主变量名"，没有密码框（填的不是秘密）。`GET /mcp` 只返回变量名，不含值，也就没有单独的"已设置"字段。
- **值的哈希放进 `contentDigest`**：授权事件重放时只能从配置与 `contentDigest` 重新计算 `configDigest`（`mcpConfigDigestV2`），不能读取宿主环境。因此远程服务的 `contentDigest` 是 `sha256({kind:'http', url, headers:{名称: sha256(当前值)}})`（变量未设置时该项为空串）。保存配置和每次连接前都会重新计算；值轮换后摘要不一致，状态变为"已变更"（`mcp-content-changed`），需要重新保存配置并重新信任。stdio 的"值轮换无需重新信任"规则不适用于远程服务。
- **只有 policy 2**：`http` 配置不能出现在 policy 1 事件里（重放校验为协议错误）。
- **URL 规范化**：配置 schema 把 `url` 转为 `new URL(value).href`；拒绝内嵌用户名密码和片段。请求头名称统一为小写，大小写不同的重名视为重复；禁止由传输自身管理的头（`Host`、`Content-Type`、`Accept`、`Mcp-Session-Id`、`Mcp-Protocol-Version` 等）。
- **不跟随重定向**：每个请求 `redirect: 'error'`，同源重定向也失败（比"不跟随跨源重定向"更严，避免带着请求头被带到别处）。
- **响应大小**：对客户端发出的 POST 的响应体按 `maxHttpResponseBytes`（2 MB）限制，超限流出错；`content-length` 超限直接拒绝。长连接的 GET 事件流不按总量限制（单条结果仍受 `maxResultBytes`）。
- **审批摘要**：远程服务的审批摘要显示 `host`（含端口），不含 `cwd`。`McpPluginOptions.cwd` 改为可选，新增可选 `host`。

## 契约变化

- **HTTP 路由**：路径不变。`POST /mcp/servers`、`PUT /mcp/servers/:id` 的 `config` 变为按 `transport` 区分的联合：
  - `stdio`：同前。
  - `http`：`{ schemaVersion: 1, id, label, transport: 'http', url, headers: { <名称>: { fromHostEnv } }, callTimeoutMs? }`，最多 16 个请求头。
  - `GET /mcp` 与各变更响应里的 `servers[].config`、`reviewedConfig` 同为该联合。
- **`@weave/mcp-client`**：新增导出 `connectMcpHttp(options)`、`parseMcpHttpUrl`、`isAllowedMcpHeaderName`、`isAllowedMcpHeaderValue`、类型 `ConnectMcpHttpOptions`；握手、目录与调用逻辑抽成 `connection-core.ts`，stdio 与 http 共用。`MCP_LIMITS` 新增 `maxHttpResponseBytes`、`maxHttpUrlBytes`、`maxHttpHeaders`。
- **`@weave/plugin-builtins`**：`McpPluginOptions.cwd` 可选，新增 `host`。
- **授权事件**：事件格式不变；`configured` 事件里的 `config` 可以是 `http` 配置，且必为 policy 2。
- **Studio**：`McpServerConfig` 变为联合类型；MCP 对话框新增"连接方式"；信任对话框与面板按传输显示。

## 安全边界

- 信任仍是显式动作；保存配置不会连接。连接前重新计算内容摘要，不一致则不连接。
- 请求头值只在连接建立时读入内存，传给传输；加入 `redactValues`，工具描述、注解与结果里出现的该值被替换为 `[REDACTED]`。
- 错误只用固定的 `McpClientError` 代码，不携带 SDK 错误文本、URL 或请求头。
- 全局本地准入守卫继续覆盖 `/mcp` 与 `/mcp/*`，本 PR 没有新增路由。

## 不做

OAuth 登录（需要它的服务现在只能用固定令牌请求头）、旧版 HTTP+SSE 传输、MCP sampling 与 elicitation。

## 测试

- `packages/mcp-client/test/http-connection.test.ts`：URL 与请求头策略；本机 `127.0.0.1` 的测试服务上列出工具、调用、请求头逐请求发送、重定向被拒且不请求目标、连接取消、单次调用超时、响应体超限、错误不含请求头值。
- `apps/server/test/mcp-http.test.ts`：配置规范化与拒绝、摘要随 URL/头名称/值变化、经 Server 的信任流程、`GET /mcp` 与授权记录不含值、值轮换与改 URL 后变为"已变更"、连接失败不泄露。
- `packages/plugin-builtins/test/mcp-tool.test.ts`：远程审批摘要用 host、仍为高风险、结果标注不可信。
- `apps/studio/test/mcp-remote.test.tsx`、`mcp-panel.test.tsx`：对话框、信任审阅、主机名标签、差异比对。
