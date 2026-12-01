import type { AgentExecutionSnapshot } from './agent-execution-types.js';
import type { AgentRuntimeEvent } from './agent-types.js';
import type { ToolDenialReason, TurnSummary } from '../workspace/workspace-types.js';
import type {
  ConversationProjection,
  ConversationRow,
  LiveOwner,
} from '../conversation/conversation-types.js';
import { appendStepReasoning } from '../conversation/reasoning-steps.js';
import type { ToolStepData, ToolStepStatus } from '../conversation/tool-step.js';
import { durableMessageKey, toolIdentityKey } from '../conversation/conversation-model.js';
import { sumUsage } from '../conversation/turn-stats.js';

export interface LiveTurnProjector {
  readonly owner: LiveOwner;
  append(event: AgentRuntimeEvent): void;
  getProjection(): ConversationProjection;
}

/** Mutable, execution-local accumulator. Accepted events are reduced exactly once. */
export function createLiveTurnProjector(
  owner: LiveOwner,
  source: AgentExecutionSnapshot,
): LiveTurnProjector {
  const userMessage = {
    role: 'user' as const,
    content: source.input.userMessage.content.filter(
      (part): part is Extract<typeof part, { type: 'text' | 'image' }> =>
        part.type === 'text' || part.type === 'image',
    ),
  };
  const captured = {
    ...source.input,
    sessionId: owner.sessionId,
    skills: source.input.skills ?? [],
    userMessage,
  };
  const user: ConversationRow = {
    id: source.userMessageId,
    role: 'user',
    text: userMessage.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join(''),
    reasoning: '',
    tools: [],
    occurredAt: source.createdAt,
    originalUserMessage: userMessage,
    images: userMessage.content
      .filter((part) => part.type === 'image')
      .map(({ mediaType, data }) => ({ mediaType, data })),
    ...(source.fileAttachments === undefined ? {} : { fileAttachments: source.fileAttachments }),
    submission: captured,
    turnId: source.turnId,
  };
  let turn: TurnSummary = {
    turnId: source.turnId,
    userMessageId: source.userMessageId,
    status: 'running',
    startedAt: source.createdAt,
    provider: source.input.provider,
    model: source.input.model,
    request: {
      provider: source.input.provider,
      model: source.input.model,
      permissionMode: source.input.permissionMode,
      ...(source.input.temperature === undefined ? {} : { temperature: source.input.temperature }),
      ...(source.input.maxTokens === undefined ? {} : { maxTokens: source.input.maxTokens }),
      ...(source.input.useProviderDefaults === undefined
        ? {}
        : { useProviderDefaults: source.input.useProviderDefaults }),
      ...(source.input.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: source.input.reasoningEffort }),
    },
    skills: { requested: source.input.skills ?? [], applications: [], failures: [] },
    modelSteps: [],
    toolResults: [],
    toolCalls: 0,
    failedToolCalls: 0,
  };
  /**
   * Assistant output is split at every message inserted into the Turn, so each
   * inserted user message sits between the replies before and after it. The
   * first segment keeps the Turn id; later ones match the durable row ids.
   */
  interface Segment {
    readonly id: string;
    text: string;
    reasoning: string;
    readonly callIds: string[];
  }
  const segments: Segment[] = [{ id: source.turnId, text: '', reasoning: '', callIds: [] }];
  const insertedRows: ConversationRow[] = [];
  /** A model step finished since the last reasoning delta (tool call, tool result or usage). */
  let stepEnded = false;
  const current = (): Segment => segments[segments.length - 1]!;
  /** A model summary of older history is being generated for this turn. */
  let compacting = false;
  const calls = new Map<
    string,
    { readonly id: string; readonly name: string; readonly arguments: string }
  >();
  const results = new Map<
    string,
    {
      readonly content: string;
      readonly status: 'completed' | 'failed';
      readonly errorCode?: string;
      readonly errorReason?: ToolDenialReason;
      readonly errorAgentId?: string;
      readonly errorAgentName?: string;
    }
  >();
  const statuses = new Map<string, ToolStepStatus>();
  let dirty = true;
  let toolsDirty = true;
  let turnDirty = true;
  let projection: ConversationProjection | undefined;
  let tools: readonly ToolStepData[] = [];
  let toolsBySegment: ReadonlyMap<string, readonly ToolStepData[]> = new Map();
  let toolOwnerByKey: ReadonlyMap<string, string> = new Map();
  let turnById: ReadonlyMap<string, TurnSummary> = new Map();
  const userByTurn = new Map([[source.turnId, user]]);
  const retryByTurn = new Map([[source.turnId, captured]]);
  const durableOwnerByKey = new Map([
    [
      durableMessageKey({ sessionId: owner.sessionId, turnId: source.turnId, messageId: user.id }),
      user.id,
    ],
  ]);
  const append = (event: AgentRuntimeEvent): void => {
    switch (event.type) {
      case 'text-delta':
        current().text += event.text;
        break;
      case 'reasoning-delta':
        if (event.text !== '') {
          const segment = current();
          // Reasoning that resumes after a tool call or usage report is a new model step.
          segment.reasoning = stepEnded
            ? appendStepReasoning(segment.reasoning, event.text)
            : segment.reasoning + event.text;
          stepEnded = false;
        }
        break;
      case 'message-inserted':
        if (insertedRows.some((row) => row.id === event.userMessageId)) break;
        insertedRows.push({
          id: event.userMessageId,
          role: 'user',
          text: event.text,
          reasoning: '',
          tools: [],
          occurredAt: new Date().toISOString(),
          turnId: source.turnId,
          delivery: 'insert',
        });
        segments.push({
          id: `${source.turnId}:${event.userMessageId}`,
          text: '',
          reasoning: '',
          callIds: [],
        });
        toolsDirty = true;
        break;
      case 'tool-call':
      case 'tool-executing':
        stepEnded = true;
        if (!calls.has(event.toolCall.id)) current().callIds.push(event.toolCall.id);
        calls.set(event.toolCall.id, event.toolCall);
        statuses.set(event.toolCall.id, event.type === 'tool-call' ? 'called' : 'executing');
        toolsDirty = true;
        break;
      case 'tool-result':
        stepEnded = true;
        results.set(event.result.toolCallId, {
          content: event.result.content,
          status: event.status ?? 'completed',
          ...(event.errorCode === undefined ? {} : { errorCode: event.errorCode }),
          ...(event.errorReason === undefined ? {} : { errorReason: event.errorReason }),
          ...(event.errorAgentId === undefined ? {} : { errorAgentId: event.errorAgentId }),
          ...(event.errorAgentName === undefined ? {} : { errorAgentName: event.errorAgentName }),
        });
        statuses.set(event.result.toolCallId, event.status ?? 'completed');
        toolsDirty = true;
        turnDirty = true;
        break;
      case 'usage': {
        stepEnded = true;
        const usage = Object.fromEntries(
          Object.entries(event.usage).filter(([, value]) => value !== undefined),
        );
        turn = {
          ...turn,
          modelSteps: [...turn.modelSteps, { startedAt: source.createdAt, usage }],
          usage: sumUsage([turn.usage, usage]),
        };
        turnDirty = true;
        break;
      }
      case 'context':
        turn = { ...turn, context: event.breakdown };
        turnDirty = true;
        break;
      case 'plan':
        turn = { ...turn, plan: event.plan };
        turnDirty = true;
        break;
      case 'context-compacting':
        compacting = true;
        break;
      case 'context-compacted':
      case 'context-compact-failed':
        compacting = false;
        break;
      case 'completed':
        return; // Runtime events cannot confirm durable completion.
    }
    dirty = true;
  };
  for (const event of source.events) append(event);
  return {
    owner,
    append,
    getProjection() {
      if (!dirty && projection !== undefined) return projection;
      if (toolsDirty) {
        tools = [...calls.values()].map((call) => {
          const result = results.get(call.id);
          return {
            toolCallId: call.id,
            name: call.name,
            arguments: call.arguments,
            status: statuses.get(call.id) ?? 'called',
            ...(result === undefined ? {} : { result: result.content }),
            ...(result?.errorReason === undefined
              ? {}
              : {
                  denial: {
                    reason: result.errorReason,
                    ...(result.errorAgentId === undefined ? {} : { agentId: result.errorAgentId }),
                    ...(result.errorAgentName === undefined
                      ? {}
                      : { agentName: result.errorAgentName }),
                  },
                }),
          };
        });
        toolOwnerByKey = new Map(
          tools.map((tool) => [
            toolIdentityKey({
              sessionId: owner.sessionId,
              turnId: owner.turnId,
              toolCallId: tool.toolCallId,
            }),
            segments.find((segment) => segment.callIds.includes(tool.toolCallId))?.id ??
              source.turnId,
          ]),
        );
        toolsBySegment = new Map(
          segments.map((segment) => [
            segment.id,
            segments.length === 1
              ? tools
              : tools.filter((tool) => segment.callIds.includes(tool.toolCallId)),
          ]),
        );
        toolsDirty = false;
      }
      if (turnDirty) {
        const toolResults = [...results.entries()].map(([toolCallId, result]) => ({
          toolCallId,
          status: result.status,
          ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
          ...(result.errorReason === undefined ? {} : { errorReason: result.errorReason }),
          ...(result.errorAgentId === undefined ? {} : { errorAgentId: result.errorAgentId }),
          ...(result.errorAgentName === undefined ? {} : { errorAgentName: result.errorAgentName }),
        }));
        turn = {
          ...turn,
          toolResults,
          toolCalls: toolResults.length,
          failedToolCalls: toolResults.filter((result) => result.status === 'failed').length,
        };
        turnById = new Map([[source.turnId, turn]]);
        turnDirty = false;
      }
      const assistants: ConversationRow[] = segments.map((segment, index) => ({
        id: segment.id,
        role: 'assistant',
        text: segment.text,
        reasoning: segment.reasoning,
        tools: toolsBySegment.get(segment.id) ?? [],
        occurredAt: source.createdAt,
        turnId: source.turnId,
        durableMessageIds: [],
        ...(compacting && index === segments.length - 1 ? { compacting: true } : {}),
      }));
      const latest = assistants[assistants.length - 1]!;
      const orderedRows: ConversationRow[] = [user];
      assistants.forEach((assistant, index) => {
        if (index > 0) orderedRows.push(insertedRows[index - 1]!);
        orderedRows.push(assistant);
      });
      projection = {
        sessionId: owner.sessionId,
        rowIds: orderedRows.map((row) => row.id),
        rowsById: new Map(orderedRows.map((row) => [row.id, row])),
        turnById,
        userByTurn,
        lastReplyIdByTurn: new Map([[source.turnId, latest.id]]),
        retryByTurn,
        toolOwnerByKey,
        durableOwnerByKey: new Map([
          ...durableOwnerByKey,
          ...insertedRows.map(
            (row) =>
              [
                durableMessageKey({
                  sessionId: owner.sessionId,
                  turnId: source.turnId,
                  messageId: row.id,
                }),
                row.id,
              ] as const,
          ),
        ]),
        latestAssistantId: latest.id,
      };
      dirty = false;
      return projection;
    },
  };
}
