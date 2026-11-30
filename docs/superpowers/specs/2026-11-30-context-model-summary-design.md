# 模型摘要压缩上下文与溢出自动重试（PR-C）设计

## 评审结论

### 来自任务说明（已定的产品决定）

1. **摘要用哪个模型**：用该会话当前的 Provider 与模型，不新增"辅助模型"配置。摘要调用的用量计入该轮用量，并单独标注"压缩"。
2. **摘要内容**：固定的中文摘要提示词，保留：用户目标与约束、已做的决定、改过和读过的文件路径、未完成事项（含计划清单）、出现过的错误与解决情况、用户明确的偏好。摘要长度上限取"上下文窗口的 10%"与 4000 token 中的较小者。
3. **保留范围**：最近若干轮原样保留（至少最近 2 个用户回合加当前回合），更早的部分被摘要替代。系统提示词、`AGENTS.md`、记忆注入不参与摘要。
4. **只追加**：新增会话事件 `context.compacted`，记录摘要文本、覆盖到哪条消息、使用的模型、压缩前后的估算 token。原始事件全部保留，`recall` 仍可按 toolCallId / path 取回原文。构建上下文时，用最新一次压缩替换它覆盖的那段历史。
5. **触发时机**：
   - 自动：每次调用模型前，确定性压缩后估算仍超过可用窗口的 85% 时，先做一次摘要压缩。
   - 溢出重试：厂商返回 `context-overflow` 时压缩一次并重试这一步一次；再次溢出按原方式失败。
   - 手动：`/compact`（PR B）。
   - 摘要调用失败或被取消：不影响原有行为（退回确定性压缩，必要时照常报 `agent-context-overflow`），并记录原因。
6. **界面**：压缩进行中显示"正在压缩上下文…"；对话里在被压缩的位置显示分隔条"已压缩更早的对话（可展开查看摘要）"；上下文面板显示最近一次压缩的时间与前后 token；刷新后可恢复。

### 本设计自己做的取舍

| 取舍 | 理由 |
| - | - |
| 覆盖点用"消息 id + 消息序号"，切点只落在用户消息之前 | 工具调用与结果成组出现在同一回合内，切在用户消息处不会拆散配对，也不依赖 turnId |
| `tokensBefore/After` 是**对话历史**的估算（不含系统提示词与工具定义） | 摘要只改变历史部分，固定部分前后相同，不计入更能反映压缩效果 |
| 单个长回合内部不做摘要（当前回合永远原样保留） | 任务说明规定保留当前回合；该情形仍由确定性压缩处理，仍溢出时照常报错 |
| 一次运行内，自动压缩失败一次后不再自动重试 | 避免每个模型步都再付一次失败的摘要调用 |
| 失败也写入只追加事件 `context.compaction-failed`（投影忽略） | 满足"记录原因"，且不引入可变状态 |
| 摘要调用不经过 `llmMiddleware` | 中间件面向 Agent 对话请求（可改写工具与消息）；摘要请求无工具、内容固定，直接走 Provider 客户端 |
| 摘要请求把历史渲染成**文本转录**而不是原消息序列 | 不需要保持工具调用配对，也避免 Provider 因工具定义缺失拒绝含工具消息的请求；工具结果在转录里再做头尾截断 |
| 压缩进行中的提示与分隔条的实时位置：运行中只显示状态，分隔条在回合结束刷新详情后出现 | 分隔条位于更早的历史行，实时叠加层只含当前回合；刷新后由持久事件恢复，行为一致 |

## 与 #38 确定性压缩的先后关系

`2026-11-18-agent-context-management-design.md` 的确定性压缩（工具结果头尾截断、旧历史骨架化）保持不变，作用于"发送视图"。摘要压缩在它**之前**改变"历史视图"，在它**之后**决定是否触发：

1. 读取会话投影，用最新一次 `context.compacted` 替换其覆盖的历史：`[摘要消息] + 覆盖点之后的消息`。
2. 对替换后的历史执行 `buildModelContext`（确定性压缩）。
3. 若 `sentTokens > 可用窗口 × 85%`（或 `overflow`），且存在可摘要的更早回合，先摘要压缩，回到第 1 步重新构建。
4. 摘要仍无法放下（`overflow`）则抛 `agent-context-overflow`，与原行为一致。

可用窗口即 `usableContextTokens(budget)`（窗口×(1-余量)-输出预留），阈值比例默认 0.85，可经 `AgentContextOptions.compactThresholdRatio` 调整。

## 契约变化

### 会话事件（`@weave/session`）

```ts
// context.compacted：只追加
{
  compactionId: string;            // UUID
  trigger: 'auto' | 'overflow' | 'manual';
  turnId?: string;                 // 触发它的回合；manual 无
  summary: string;                 // 摘要正文
  coveredThroughMessageId: string; // 被摘要覆盖的最后一条消息
  coveredThroughSequence: number;  // 该消息的事件序号；之后的消息原样保留
  provider: string; model: string; // 生成摘要使用的模型
  tokensBefore: number;            // 压缩前对话历史估算 token
  tokensAfter: number;             // 压缩后对话历史估算 token（含摘要消息）
  usage?: TokenUsage;              // 摘要调用的厂商用量
}
// context.compaction-failed：只追加，仅记录
{ trigger; turnId?; reason: string /* 错误码 */; message?: string }
```

- 投影新增 `SessionProjection.compactions[]`（按事件顺序），并校验：`coveredThroughMessageId` 必须指向已存在的消息且序号一致，覆盖点不得早于上一次压缩。
- 压缩事件不属于任何回合，可在回合进行中（自动/溢出）或会话空闲时（手动）追加。归档会话不接受。

### Runtime（`@weave/runtime`）

- `AgentRuntimeEvent` 新增：`context-compacting`（`trigger`）、`context-compacted`（`compaction` 摘要信息，含 token 前后与用量，不含摘要全文）、`context-compact-failed`（`trigger`、`reason`）。
- `AgentContextOptions` 新增可选：`compactThresholdRatio`（0.85）、`keepRecentTurns`（2）、`summaryWindowRatio`（0.1）、`summaryMaxTokens`（4000）、`autoCompact`（true）。
- 新增导出 `createContextCompactor`：自动、溢出与（PR B）手动共用的压缩入口；以及纯函数 `planCompaction`、`applyCompaction`。
- 新增 `context/compaction.ts`，不改变 `buildModelContext` 的签名。

### Server

- `GET /sessions/:sessionId` 的 `SessionDetail` 新增 `compactions[]`（含摘要正文，供界面展开与刷新恢复）。

### Studio（只读 schema，前后端两份）

- `sessionDetailSchema.compactions`（默认 `[]`）；`agentRuntimeEventSchema` 新增三个压缩事件。
- 对话行 `ConversationRow.compactedBefore`：该行之前有一次压缩分隔条。上下文面板读取 `StudioSession.compactions`。

## 保留范围的计算

`planCompaction(messages, compactions, keepUserMessages)`：

1. 取会话消息中所有 `role === 'user'` 的位置；用户消息数不超过 `keepUserMessages` 时不压缩。
2. 切点 = 倒数第 `keepUserMessages` 条用户消息的位置；运行中取 `keepRecentTurns + 1`（多出的 1 是当前回合），手动压缩取 `keepRecentTurns`。
3. 待摘要区间 = 上一次压缩覆盖点之后、切点之前的消息；为空则不压缩。
4. 新摘要 = 对"上一次摘要 + 待摘要区间"的再摘要，因此始终只有最新一条摘要被发送，历史不会随压缩次数线性增长。

## 摘要调用

- 请求：系统消息为固定中文摘要提示词；用户消息为文本转录（上一次摘要 + 区间内消息，工具结果头尾截断，整体超出窗口时逐级缩小截断阈值）。不带工具，`maxTokens` = `min(窗口×10%, 4000)`。
- 输出为空、流异常或厂商报错一律视为失败；被取消（`AbortSignal`）时向上抛出取消，由运行时按原有取消流程处理。
- 用量：写入 `context.compacted.usage`，并随 `context-compacted` 事件到 Studio，用量面板单独列"压缩"。

## 与 recall、计划清单、子任务的关系

- `recall` 读取的是 `tool-result.created` 原始事件，与压缩无关；摘要里保留工具调用 id 与路径，模型仍可取回原文。
- 计划清单来自 `step.completed.payload.plan`，不在被摘要的消息里；摘要提示词要求保留未完成事项，运行时的计划面板不受影响。
- 子任务（child session）是独立会话，各自按自己的历史压缩；父会话的摘要只包含子任务的工具调用与结果文本。

## 取消与失败

| 情形 | 行为 |
| - | - |
| 摘要期间用户取消运行 | 取消沿用原流程，不写 `context.compacted`，不写失败事件 |
| 摘要调用报错或输出为空 | 写 `context.compaction-failed`，发 `context-compact-failed`，退回确定性压缩；仍溢出则 `agent-context-overflow` |
| 溢出重试后再次溢出 | 按原方式抛 `agent-context-overflow` |
| 无可摘要区间 | 不调用模型，不写事件，按原行为 |

## 测试计划

- runtime：触发阈值时调用摘要并写入事件；溢出后压缩并只重试一次；摘要失败回退；构建上下文用最新压缩替换覆盖范围；`recall` 仍取回原文；`planCompaction` 边界。
- session：事件 schema、投影校验与刷新恢复（含投影缓存）。
- server：`SessionDetail.compactions`。
- studio：事件解析、分隔条、上下文面板。
- 全部使用 mock Provider 构造超长会话。

## 不做

辅助模型配置、按 token 精确计费、跨会话共享摘要。
