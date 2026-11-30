import type { LlmRequest, Message, TokenUsage } from '@weave/protocol';
import {
  projectMessageFileContexts,
  projectMessageWorkspaceContexts,
  projectSession,
  type CompactionTrigger,
  type SessionCompaction,
  type SessionEventStore,
} from '@weave/session';
import type { AgentCompactionNotice, AgentRunnerOptions } from '../agent-types.js';
import { renderSessionModelHistory } from '../file-context-render.js';
import { truncateToTokens, usableContextTokens } from './build-context.js';
import { resolveContextWindowTokens, resolveLlmProvider } from './llm-resolve.js';
import { estimateMessageTokens, estimateTokens } from './token-estimate.js';

/** Previous Turns kept verbatim next to the current one; the brief's minimum. */
export const defaultKeepRecentTurns = 2;
/** Auto-compaction starts when the deterministic send window passes this share. */
export const defaultCompactThresholdRatio = 0.85;
const defaultSummaryWindowRatio = 0.1;
const defaultSummaryMaxTokens = 4000;
const defaultMarginRatio = 0.05;

/** One Session message as the model would see it, with its durable identity. */
export interface HistoryEntry {
  readonly messageId: string;
  readonly sequence: number;
  readonly message: Message;
}

/** Where a new summary cuts the history and what it must cover. */
export interface CompactionPlan {
  /** Index in the entries of the first message kept verbatim. */
  readonly cutIndex: number;
  /** The last message the new summary covers. */
  readonly covered: HistoryEntry;
  /** Messages not yet covered by the previous summary and before the cut. */
  readonly range: readonly HistoryEntry[];
  /** The summary in effect before this compaction, folded into the new one. */
  readonly previousSummary: string | undefined;
}

/** The fixed Chinese prompt for the summarizer; the size hint is the only variable. */
export function summaryInstruction(maxTokens: number): string {
  return [
    '你是对话压缩器。下面是一段更早的人机对话转录（可能先给出此前的摘要）。',
    '请写一份供同一个助手无缝继续工作的中文摘要，只输出摘要正文，不要寒暄，不要调用工具。',
    '摘要按以下小标题分节，没有内容的小节写“无”：',
    '1. 用户目标与约束',
    '2. 已做的决定（含理由）',
    '3. 改过和读过的文件（写完整路径，并说明做了什么）',
    '4. 未完成事项（含计划清单里尚未完成的步骤）',
    '5. 出现过的错误与解决情况',
    '6. 用户明确的偏好',
    '要求：事实不确定时如实写明，不要编造；保留关键标识符（路径、命令、数字）与工具调用标记 id=…，以便之后按 id 取回原文；不要复述大段文件内容；',
    `篇幅控制在约 ${maxTokens} token 以内。`,
  ].join('\n');
}

/** Prefix of the message that stands in for the compacted history. */
export const summaryMessagePrefix =
  '[以下是更早对话的摘要；原文仍保存在会话中，需要细节时可用 recall 工具按 toolCallId 或 path 取回]';

/** The user-role message that replaces the history a compaction covers. */
export function summaryMessage(summary: string): Message {
  return { role: 'user', content: [{ type: 'text', text: `${summaryMessagePrefix}\n${summary}` }] };
}

/**
 * Replaces the history covered by the latest compaction with its summary.
 * Messages after the covered point keep their identity, so tool-result status
 * lookups keyed by message object keep working.
 */
export function applyCompaction(
  entries: readonly HistoryEntry[],
  latest: Pick<SessionCompaction, 'summary' | 'coveredThroughSequence'> | undefined,
): readonly Message[] {
  if (latest === undefined) return entries.map((entry) => entry.message);
  return [
    summaryMessage(latest.summary),
    ...entries
      .filter((entry) => entry.sequence > latest.coveredThroughSequence)
      .map((entry) => entry.message),
  ];
}

/**
 * Chooses what the next summary covers: everything before the
 * `keepUserMessages`-th most recent user message that the previous summary does
 * not cover yet. Cutting at a user message keeps tool-call pairs intact.
 */
export function planCompaction(input: {
  readonly entries: readonly HistoryEntry[];
  readonly latest: Pick<SessionCompaction, 'summary' | 'coveredThroughSequence'> | undefined;
  readonly keepUserMessages: number;
}): CompactionPlan | undefined {
  const keep = Math.max(1, input.keepUserMessages);
  const userIndexes = input.entries.flatMap((entry, index) =>
    entry.message.role === 'user' ? [index] : [],
  );
  if (userIndexes.length <= keep) return undefined;
  const cutIndex = userIndexes[userIndexes.length - keep]!;
  const covered = input.entries[cutIndex - 1];
  if (covered === undefined) return undefined;
  const previousSequence = input.latest?.coveredThroughSequence ?? 0;
  if (covered.sequence <= previousSequence) return undefined;
  const range = input.entries
    .slice(0, cutIndex)
    .filter((entry) => entry.sequence > previousSequence);
  if (range.length === 0) return undefined;
  return { cutIndex, covered, range, previousSummary: input.latest?.summary };
}

interface TranscriptCaps {
  readonly toolResultTokens: number;
  readonly messageTokens: number;
}

const transcriptCaps: readonly TranscriptCaps[] = [
  { toolResultTokens: 1200, messageTokens: 6000 },
  { toolResultTokens: 400, messageTokens: 2000 },
  { toolResultTokens: 120, messageTokens: 600 },
];

function textOf(message: Message): string {
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function renderEntry(message: Message, caps: TranscriptCaps): string {
  const images = message.content.filter((part) => part.type === 'image').length;
  const imageNote = images === 0 ? '' : `\n[含 ${images} 张图片]`;
  if (message.role === 'tool') {
    return `[工具结果 id=${message.toolCallId}]\n${truncateToTokens(textOf(message), caps.toolResultTokens).text}`;
  }
  const label = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '系统';
  const lines = [
    `[${label}]\n${truncateToTokens(textOf(message), caps.messageTokens).text}${imageNote}`,
  ];
  if (message.role === 'assistant') {
    for (const call of message.toolCalls ?? []) {
      const args =
        call.arguments.length > 400 ? `${call.arguments.slice(0, 400)}…` : call.arguments;
      lines.push(`[调用工具 ${call.name} id=${call.id}] ${args}`);
    }
  }
  return lines.join('\n');
}

/** Renders the range as plain text so no tool-call pairing is needed. */
export function renderTranscript(
  plan: Pick<CompactionPlan, 'range' | 'previousSummary'>,
  inputBudgetTokens: number,
): string {
  const head =
    plan.previousSummary === undefined ? '' : `## 此前的摘要\n${plan.previousSummary}\n\n`;
  let transcript = '';
  for (const caps of transcriptCaps) {
    transcript = `${head}## 需要压缩的对话\n${plan.range.map((entry) => renderEntry(entry.message, caps)).join('\n\n')}`;
    if (estimateTokens(transcript) <= inputBudgetTokens) return transcript;
  }
  return truncateToTokens(transcript, Math.max(1, inputBudgetTokens)).text;
}

function describeError(error: unknown): { readonly reason: string; readonly message: string } {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  return {
    reason: typeof code === 'string' && code !== '' ? code : 'compaction-failed',
    message: error instanceof Error ? error.message : 'Context summary failed',
  };
}

export type CompactionOutcome =
  | { readonly status: 'compacted'; readonly compaction: AgentCompactionNotice }
  | { readonly status: 'skipped'; readonly reason: 'nothing-to-compact' }
  | { readonly status: 'failed'; readonly reason: string; readonly message: string };

export interface CompactionRequest {
  readonly sessionId: string;
  readonly provider: string;
  readonly model: string;
  readonly trigger: CompactionTrigger;
  /** The Turn that triggered an automatic compaction; its user message is kept. */
  readonly turnId?: string | undefined;
  /** Automatic runs keep the current Turn on top of the recent ones. */
  readonly hasCurrentTurn: boolean;
  readonly reasoningEffort?: string | undefined;
  readonly signal: AbortSignal;
  /** Called right before the summary model call, once a range exists. */
  readonly onStart?: (() => void) | undefined;
}

export interface ContextCompactor {
  compact(request: CompactionRequest): Promise<CompactionOutcome>;
}

export type ContextCompactorOptions = Pick<
  AgentRunnerOptions,
  'llm' | 'llmRegistry' | 'context' | 'sessionStore'
>;

function sum(messages: readonly Message[]): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message), 0);
}

/**
 * Summarizes older history with the Session's own model and appends a
 * `context.compacted` fact. Shared by the Agent Runner (automatic and
 * overflow compaction) and by manual compaction hosts.
 */
export function createContextCompactor(options: ContextCompactorOptions): ContextCompactor {
  const store: SessionEventStore = options.sessionStore;
  return {
    async compact(request) {
      request.signal.throwIfAborted();
      const events = await store.read(request.sessionId);
      const projection = projectSession(events);
      const entries: HistoryEntry[] = renderSessionModelHistory(
        projection.messages,
        projectMessageFileContexts(events),
        projectMessageWorkspaceContexts(events),
      ).map((message, index) => ({
        message,
        messageId: projection.messages[index]!.messageId,
        sequence: projection.messages[index]!.sequence,
      }));
      const latest = projection.compactions.at(-1);
      const keepRecentTurns = options.context?.keepRecentTurns ?? defaultKeepRecentTurns;
      const plan = planCompaction({
        entries,
        latest,
        keepUserMessages: request.hasCurrentTurn ? keepRecentTurns + 1 : keepRecentTurns,
      });
      if (plan === undefined) return { status: 'skipped', reason: 'nothing-to-compact' };

      request.onStart?.();
      const failure = async (error: unknown): Promise<CompactionOutcome> => {
        request.signal.throwIfAborted();
        const { reason, message } = describeError(error);
        try {
          await store.append(request.sessionId, [
            {
              type: 'context.compaction-failed',
              payload: {
                trigger: request.trigger,
                ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
                reason,
                message: message.slice(0, 500),
              },
            },
          ]);
        } catch {
          // The failure record is diagnostic only; losing it must not mask the cause.
        }
        return { status: 'failed', reason, message };
      };

      let summary = '';
      let usage: TokenUsage | undefined;
      try {
        const { client, descriptor } = resolveLlmProvider(options, request.provider);
        const windowTokens = resolveContextWindowTokens(options, descriptor);
        const summaryMax = Math.max(
          64,
          Math.min(
            Math.floor(
              windowTokens * (options.context?.summaryWindowRatio ?? defaultSummaryWindowRatio),
            ),
            options.context?.summaryMaxTokens ?? defaultSummaryMaxTokens,
          ),
        );
        const instruction = summaryInstruction(summaryMax);
        const usable = usableContextTokens({
          windowTokens,
          reserveOutputTokens: summaryMax,
          marginRatio: options.context?.marginRatio ?? defaultMarginRatio,
        });
        const inputBudget = Math.max(256, usable - estimateTokens(instruction) - 64);
        const llmRequest: LlmRequest = {
          provider: request.provider,
          model: request.model,
          messages: [
            { role: 'system', content: [{ type: 'text', text: instruction }] },
            {
              role: 'user',
              content: [{ type: 'text', text: renderTranscript(plan, inputBudget) }],
            },
          ],
          maxTokens: summaryMax,
          temperature: 0.2,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: request.reasoningEffort }),
        };
        for await (const event of client.stream(llmRequest, { signal: request.signal })) {
          if (event.type === 'text-delta') summary += event.text;
          else if (event.type === 'finish' && event.usage !== undefined) usage = event.usage;
        }
        summary = summary.trim();
        if (summary === '') {
          throw Object.assign(new Error('The model returned an empty summary'), {
            code: 'compaction-empty',
          });
        }
      } catch (error: unknown) {
        return failure(error);
      }

      request.signal.throwIfAborted();
      const compactionId = crypto.randomUUID();
      const tokensBefore = sum(applyCompaction(entries, latest));
      const tokensAfter = sum(
        applyCompaction(entries, { summary, coveredThroughSequence: plan.covered.sequence }),
      );
      const usageFields =
        usage === undefined
          ? {}
          : {
              usage: Object.fromEntries(
                Object.entries(usage).filter(([, value]) => typeof value === 'number'),
              ) as TokenUsage,
            };
      await store.append(request.sessionId, [
        {
          type: 'context.compacted',
          payload: {
            compactionId,
            trigger: request.trigger,
            ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
            summary,
            coveredThroughMessageId: plan.covered.messageId,
            coveredThroughSequence: plan.covered.sequence,
            provider: request.provider,
            model: request.model,
            tokensBefore,
            tokensAfter,
            ...usageFields,
          },
        },
      ]);
      return {
        status: 'compacted',
        compaction: {
          compactionId,
          trigger: request.trigger,
          coveredThroughMessageId: plan.covered.messageId,
          coveredThroughSequence: plan.covered.sequence,
          provider: request.provider,
          model: request.model,
          tokensBefore,
          tokensAfter,
          ...usageFields,
        },
      };
    },
  };
}
