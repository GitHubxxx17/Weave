import { describe, expect, it } from 'vitest';
import { executionTurnView } from '../src/features/agent/agent-execution-view.js';
import type { AgentExecutionSnapshot } from '../src/features/agent/agent-execution-types.js';
import { createLiveTurnProjector } from '../src/features/agent/live-turn-projector.js';
import type { AgentRuntimeEvent } from '../src/features/agent/agent-types.js';
import {
  getConversationRow,
  projectConversation,
} from '../src/features/conversation/conversation-model.js';
import {
  conversationTranscript,
  transcriptMessages,
} from '../src/features/conversation/conversation-transcript-model.js';

const snapshot: AgentExecutionSnapshot = {
  executionId: 'e',
  requestId: 'r',
  sessionId: 's',
  turnId: 't',
  userMessageId: 'u',
  status: 'running',
  cursor: 'e:r:0',
  createdAt: '2026-11-30T00:00:00.000Z',
  input: {
    provider: 'p',
    model: 'm',
    permissionMode: 'ask',
    userMessage: { role: 'user', content: [{ type: 'text', text: 'q' }] },
  },
  events: [],
};
const owner = {
  sessionId: 's',
  executionId: 'e',
  turnId: 't',
  userMessageId: 'u',
  runId: 'run',
  epoch: 1,
};
const call = (id: string): AgentRuntimeEvent => ({
  type: 'tool-call',
  toolCall: { id, name: 'read', arguments: '{}' },
});
const result = (id: string): AgentRuntimeEvent => ({
  type: 'tool-result',
  result: { toolCallId: id, name: 'read', content: 'ok', truncated: false },
});
const reasoning = (text: string): AgentRuntimeEvent => ({ type: 'reasoning-delta', text });

function stepEvents(steps: readonly string[]): AgentRuntimeEvent[] {
  return steps.flatMap((text, index) => [
    reasoning(text.slice(0, 3)),
    reasoning(text.slice(3)),
    call(`c${index}`),
    result(`c${index}`),
  ]);
}

function history(steps: readonly string[]) {
  return projectConversation({
    id: 's',
    title: 's',
    lastSequence: 9,
    turns: [],
    messages: [
      { role: 'user', messageId: 'u', turnId: 't', content: [{ type: 'text', text: 'q' }] },
      ...steps.map((text, index) => ({
        role: 'assistant' as const,
        messageId: `a${index}`,
        turnId: 't',
        content: text === '' ? [] : [{ type: 'reasoning' as const, text }],
        toolCalls: [{ id: `c${index}`, name: 'read', arguments: '{}' }],
      })),
    ],
  } as never);
}

const cases: readonly (readonly [string, readonly string[]])[] = [
  ['English', ['I will read it in parallel.', 'Let me explore more.']],
  ['Chinese', ['先读取文件。', '再检查结果。']],
  ['lowercase start', ['reading the file now.', 'now checking the result.']],
];

describe('reasoning of consecutive model steps', () => {
  it.each(cases)('is separated by a blank line (%s)', (_name, steps) => {
    const joined = steps.join('\n\n');
    expect(getConversationRow(history(steps), 't')?.reasoning).toBe(joined);
    const live = createLiveTurnProjector(owner, snapshot);
    for (const event of stepEvents(steps)) live.append(event);
    expect(live.getProjection().rowsById.get('t')?.reasoning).toBe(joined);
    const view = executionTurnView({ ...snapshot, events: stepEvents(steps) });
    const assistant = view.messages.find((message) => message.role === 'assistant');
    expect(JSON.stringify(assistant?.content)).toContain(JSON.stringify(joined).slice(1, -1));
  });

  it('live and history projections agree', () => {
    const steps = ['先读取文件。', 'second step', 'Third step.'];
    const live = createLiveTurnProjector(owner, snapshot);
    for (const event of stepEvents(steps)) live.append(event);
    expect(live.getProjection().rowsById.get('t')?.reasoning).toBe(
      getConversationRow(history(steps), 't')?.reasoning,
    );
  });

  it('adds no separator for a single step, fragments or steps without reasoning', () => {
    expect(getConversationRow(history(['only one step.']), 't')?.reasoning).toBe('only one step.');
    expect(getConversationRow(history(['', 'a', '', 'b', '']), 't')?.reasoning).toBe('a\n\nb');
    const live = createLiveTurnProjector(owner, snapshot);
    live.append(reasoning('one '));
    live.append(reasoning('step'));
    live.append(call('x'));
    live.append(result('x'));
    live.append({ type: 'usage', provider: 'p', model: 'm', usage: { totalTokens: 1 } });
    expect(live.getProjection().rowsById.get('t')?.reasoning).toBe('one step');
  });

  it('feeds the full-text view and Markdown export without guessing boundaries', () => {
    const view = history(['in parallel.', 'Mr.smith checks.', '再看一次。']);
    const messages = transcriptMessages(view, { reasoning: true, tools: false });
    expect(messages.at(-1)?.reasoning).toEqual(['in parallel.', 'Mr.smith checks.', '再看一次。']);
    // Glued text inside one step is left alone now that boundaries are explicit.
    const glued = history(['in parallel.Let me']);
    expect(transcriptMessages(glued, { reasoning: true, tools: false }).at(-1)?.reasoning).toEqual([
      'in parallel.Let me',
    ]);
    const markdown = conversationTranscript(view, { reasoning: true, tools: false });
    expect(markdown).toContain('> 思考\n>\n> in parallel.\n>\n> Mr.smith checks.\n>\n> 再看一次。');
  });
});
