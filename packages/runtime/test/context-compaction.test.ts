import { describe, expect, it } from 'vitest';
import type { LlmClient } from '@weave/llm';
import type { LlmRequest, StreamEvent } from '@weave/protocol';
import {
  createInMemorySessionEventStore,
  projectSession,
  type NewSessionEvent,
  type SessionEventStore,
} from '@weave/session';
import {
  applyCompaction,
  createAgentRunner,
  createContextCompactor,
  createSessionRecallResolver,
  planCompaction,
  summaryMessagePrefix,
  type AgentRunRequest,
  type AgentRuntimeEvent,
  type HistoryEntry,
} from '../src/index.js';

const sessionId = 'session-1';
const summaryText = '摘要：用户在修复登录问题，已读 src/a.ts。';

async function collect(events: AsyncIterable<AgentRuntimeEvent>): Promise<AgentRuntimeEvent[]> {
  const result: AgentRuntimeEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}

/** A user message that is never compressed by the deterministic builder. */
const userText = (turn: number, length: number): string =>
  `第${turn}轮：`.concat('字'.repeat(length));

function seedTurn(turn: number, length: number): NewSessionEvent[] {
  const turnId = `turn-${turn}`;
  const userMessageId = `user-${turn}`;
  const callId = `call-${turn}`;
  return [
    {
      type: 'message.created',
      payload: {
        messageId: userMessageId,
        message: { role: 'user', content: [{ type: 'text', text: userText(turn, length) }] },
      },
    },
    { type: 'turn.started', payload: { turnId, userMessageId } },
    { type: 'step.started', payload: { turnId, stepId: `m1-${turn}`, kind: 'model' } },
    {
      type: 'message.created',
      payload: {
        messageId: `assistant-${turn}`,
        message: {
          role: 'assistant',
          content: [],
          toolCalls: [{ id: callId, name: 'read_file', arguments: '{"path":"src/a.ts"}' }],
        },
      },
    },
    { type: 'step.completed', payload: { turnId, stepId: `m1-${turn}`, status: 'completed' } },
    { type: 'step.started', payload: { turnId, stepId: `t-${turn}`, kind: 'tool' } },
    {
      type: 'tool-call.created',
      payload: {
        turnId,
        stepId: `t-${turn}`,
        toolCall: { id: callId, name: 'read_file', arguments: '{"path":"src/a.ts"}' },
      },
    },
    {
      type: 'tool-result.created',
      payload: {
        turnId,
        stepId: `t-${turn}`,
        toolCallId: callId,
        name: 'read_file',
        content: `ORIGINAL-${turn}`,
        truncated: false,
        status: 'completed',
      },
    },
    {
      type: 'message.created',
      payload: {
        messageId: `tool-${turn}`,
        message: {
          role: 'tool',
          toolCallId: callId,
          content: [{ type: 'text', text: `ORIGINAL-${turn}` }],
        },
      },
    },
    { type: 'step.completed', payload: { turnId, stepId: `t-${turn}`, status: 'completed' } },
    { type: 'step.started', payload: { turnId, stepId: `m2-${turn}`, kind: 'model' } },
    {
      type: 'message.created',
      payload: {
        messageId: `reply-${turn}`,
        message: { role: 'assistant', content: [{ type: 'text', text: `已处理第${turn}轮` }] },
      },
    },
    { type: 'step.completed', payload: { turnId, stepId: `m2-${turn}`, status: 'completed' } },
    { type: 'turn.completed', payload: { turnId, status: 'completed' } },
  ];
}

async function seededStore(turns: number, length: number): Promise<SessionEventStore> {
  const store = createInMemorySessionEventStore();
  const events: NewSessionEvent[] = [{ type: 'session.created', payload: {} }];
  for (let turn = 1; turn <= turns; turn += 1) events.push(...seedTurn(turn, length));
  await store.append(sessionId, events);
  return store;
}

const isSummaryRequest = (request: LlmRequest): boolean =>
  request.messages[0]?.content.some(
    (part) => part.type === 'text' && part.text.includes('对话压缩器'),
  ) === true;

function textOfRequest(request: LlmRequest): string {
  return request.messages
    .flatMap((message) => message.content)
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

interface MockOptions {
  readonly summary?: () => AsyncIterable<StreamEvent> | Promise<never> | never;
  readonly normal?: (call: number) => AsyncIterable<StreamEvent>;
}

function mockLlm(options: MockOptions = {}): {
  readonly client: LlmClient;
  readonly summaries: LlmRequest[];
  readonly normals: LlmRequest[];
} {
  const summaries: LlmRequest[] = [];
  const normals: LlmRequest[] = [];
  const client: LlmClient = {
    stream(request, streamOptions): AsyncIterable<StreamEvent> {
      if (isSummaryRequest(request)) {
        summaries.push(structuredClone(request));
        if (options.summary !== undefined) {
          const result = options.summary();
          return result as AsyncIterable<StreamEvent>;
        }
        return (async function* () {
          streamOptions?.signal?.throwIfAborted();
          yield { type: 'text-delta', text: summaryText } as const;
          yield {
            type: 'finish',
            reason: 'stop',
            usage: { inputTokens: 700, outputTokens: 40 },
          } as const;
        })();
      }
      normals.push(structuredClone(request));
      if (options.normal !== undefined) return options.normal(normals.length);
      return (async function* () {
        yield { type: 'text-delta', text: '好的' } as const;
        yield { type: 'finish', reason: 'stop' } as const;
      })();
    },
  };
  return { client, summaries, normals };
}

const overflow = (): AsyncIterable<StreamEvent> => ({
  [Symbol.asyncIterator]() {
    return {
      async next(): Promise<IteratorResult<StreamEvent>> {
        throw Object.assign(new Error('too long'), { code: 'context-overflow', retryable: false });
      },
    };
  },
});

const request = (text = '继续'): AgentRunRequest => ({
  sessionId,
  userMessage: { role: 'user', content: [{ type: 'text', text }] },
  provider: 'mock',
  model: 'test-model',
});

const smallWindow = { defaultWindowTokens: 6000, reserveOutputTokens: 500 } as const;

async function compactedEvents(store: SessionEventStore) {
  return (await store.read(sessionId)).filter((event) => event.type === 'context.compacted');
}

describe('planCompaction and applyCompaction', () => {
  const entry = (sequence: number, role: 'user' | 'assistant', id: string): HistoryEntry => ({
    messageId: id,
    sequence,
    message: { role, content: [{ type: 'text', text: id }] },
  });
  const entries = [
    entry(2, 'user', 'u1'),
    entry(3, 'assistant', 'a1'),
    entry(5, 'user', 'u2'),
    entry(6, 'assistant', 'a2'),
    entry(8, 'user', 'u3'),
    entry(9, 'user', 'u4'),
  ];

  it('cuts before the Nth most recent user message and covers what precedes it', () => {
    const plan = planCompaction({ entries, latest: undefined, keepUserMessages: 3 });
    expect(plan?.covered.messageId).toBe('a1');
    expect(plan?.range.map((item) => item.messageId)).toEqual(['u1', 'a1']);
  });

  it('does nothing when the recent turns already cover the history', () => {
    expect(planCompaction({ entries, latest: undefined, keepUserMessages: 4 })).toBeUndefined();
    expect(
      planCompaction({
        entries,
        latest: { summary: 's', coveredThroughSequence: 3 },
        keepUserMessages: 3,
      }),
    ).toBeUndefined();
  });

  it('only summarizes messages the previous summary does not cover', () => {
    const plan = planCompaction({
      entries,
      latest: { summary: '旧摘要', coveredThroughSequence: 3 },
      keepUserMessages: 2,
    });
    expect(plan?.range.map((item) => item.messageId)).toEqual(['u2', 'a2']);
    expect(plan?.previousSummary).toBe('旧摘要');
  });

  it('replaces covered history with one summary message and keeps later object identity', () => {
    const messages = applyCompaction(entries, { summary: 'S', coveredThroughSequence: 6 });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ role: 'user' });
    expect(JSON.stringify(messages[0])).toContain(summaryMessagePrefix);
    expect(messages[1]).toBe(entries[4]!.message);
    expect(applyCompaction(entries, undefined)).toHaveLength(entries.length);
  });
});

describe('Agent Runner model-summary compaction', () => {
  it('summarizes before the request when the estimate passes the threshold', async () => {
    const store = await seededStore(6, 1000);
    const { client, summaries, normals } = mockLlm();
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    const events = await collect(runner.run(request()));

    expect(summaries).toHaveLength(1);
    expect(normals).toHaveLength(1);
    const types = events.map((event) => event.type);
    expect(types.indexOf('context-compacting')).toBeLessThan(types.indexOf('context-compacted'));
    expect(types.indexOf('context-compacted')).toBeLessThan(types.indexOf('text-delta'));
    expect(events.find((event) => event.type === 'context-compacting')).toMatchObject({
      trigger: 'auto',
    });
    const compacted = events.find((event) => event.type === 'context-compacted');
    expect(compacted).toMatchObject({
      compaction: {
        trigger: 'auto',
        coveredThroughMessageId: 'reply-4',
        usage: { inputTokens: 700, outputTokens: 40 },
      },
    });
    if (compacted?.type !== 'context-compacted') throw new Error('missing compaction');
    expect(compacted.compaction.tokensAfter).toBeLessThan(compacted.compaction.tokensBefore);

    const stored = await compactedEvents(store);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.payload).toMatchObject({
      summary: summaryText,
      trigger: 'auto',
      provider: 'mock',
      model: 'test-model',
      coveredThroughMessageId: 'reply-4',
      turnId: expect.any(String),
    });
    expect(projectSession(await store.read(sessionId)).compactions).toHaveLength(1);
  });

  it('sends the summary instead of the covered history and keeps the recent turns', async () => {
    const store = await seededStore(6, 1000);
    const { client, normals } = mockLlm();
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    await collect(runner.run(request('现在继续第七轮')));

    const sent = normals[0]!;
    const text = textOfRequest(sent);
    expect(text).toContain(summaryMessagePrefix);
    expect(text).toContain(summaryText);
    expect(text).not.toContain('第1轮：');
    expect(text).not.toContain('第3轮：');
    expect(text).toContain('第5轮：');
    expect(text).toContain('第6轮：');
    expect(text).toContain('现在继续第七轮');
    // Tool calls stay paired in what remains.
    const roles = sent.messages.map((message) => message.role);
    const toolIndex = roles.indexOf('tool');
    expect(roles[toolIndex - 1]).toBe('assistant');
  });

  it('keeps the covered tool results readable through recall', async () => {
    const store = await seededStore(6, 1000);
    const { client } = mockLlm();
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });
    await collect(runner.run(request()));

    const results = await createSessionRecallResolver(store)(
      sessionId,
      new AbortController().signal,
    );
    expect(results.find((item) => item.toolCallId === 'call-1')?.content).toBe('ORIGINAL-1');
    const events = await store.read(sessionId);
    expect(events.filter((event) => event.type === 'message.created').length).toBeGreaterThan(24);
  });

  it('does not call the model for a summary below the threshold', async () => {
    const store = await seededStore(6, 20);
    const { client, summaries, normals } = mockLlm();
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    await collect(runner.run(request()));

    expect(summaries).toHaveLength(0);
    expect(normals).toHaveLength(1);
    expect(await compactedEvents(store)).toHaveLength(0);
  });

  it('does nothing when only the recent turns exist', async () => {
    const store = await seededStore(2, 3000);
    const { client, summaries } = mockLlm();
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    await expect(collect(runner.run(request()))).rejects.toMatchObject({
      code: 'agent-context-overflow',
    });
    expect(summaries).toHaveLength(0);
  });

  it('compacts once on provider overflow and retries the step once', async () => {
    const store = await seededStore(5, 20);
    const { client, summaries, normals } = mockLlm({
      normal: (call) =>
        call === 1
          ? overflow()
          : (async function* () {
              yield { type: 'text-delta', text: '好的' } as const;
              yield { type: 'finish', reason: 'stop' } as const;
            })(),
    });
    const runner = createAgentRunner({ llm: client, sessionStore: store });

    const events = await collect(runner.run(request()));

    expect(summaries).toHaveLength(1);
    expect(normals).toHaveLength(2);
    expect(events.find((event) => event.type === 'context-compacting')).toMatchObject({
      trigger: 'overflow',
    });
    expect(textOfRequest(normals[0]!)).not.toContain(summaryMessagePrefix);
    expect(textOfRequest(normals[1]!)).toContain(summaryMessagePrefix);
    expect(events.filter((event) => event.type === 'context').length).toBe(2);
    expect((await compactedEvents(store))[0]?.payload).toMatchObject({ trigger: 'overflow' });
    expect(projectSession(await store.read(sessionId)).turns.at(-1)?.status).toBe('completed');
  });

  it('fails as before when the retry overflows again', async () => {
    const store = await seededStore(5, 20);
    const { client, summaries, normals } = mockLlm({ normal: () => overflow() });
    const runner = createAgentRunner({ llm: client, sessionStore: store });

    await expect(collect(runner.run(request()))).rejects.toMatchObject({
      code: 'agent-context-overflow',
    });

    expect(summaries).toHaveLength(1);
    expect(normals).toHaveLength(2);
    expect(projectSession(await store.read(sessionId)).turns.at(-1)).toMatchObject({
      status: 'failed',
      reason: 'agent-context-overflow',
    });
  });

  it('falls back to deterministic compression and records why when the summary fails', async () => {
    const store = await seededStore(6, 1000);
    const { client, summaries } = mockLlm({
      summary: () => {
        throw Object.assign(new Error('provider down'), { code: 'provider-unavailable' });
      },
    });
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    let thrown: unknown;
    const events: AgentRuntimeEvent[] = [];
    try {
      for await (const event of runner.run(request())) events.push(event);
    } catch (error) {
      thrown = error;
    }

    expect(summaries).toHaveLength(1);
    expect(thrown).toMatchObject({ code: 'agent-context-overflow' });
    expect(events.find((event) => event.type === 'context-compact-failed')).toMatchObject({
      trigger: 'auto',
      reason: 'provider-unavailable',
    });
    const stored = await store.read(sessionId);
    expect(stored.some((event) => event.type === 'context.compacted')).toBe(false);
    expect(
      stored.find((event) => event.type === 'context.compaction-failed')?.payload,
    ).toMatchObject({
      trigger: 'auto',
      reason: 'provider-unavailable',
    });
  });

  it('records an empty summary as a failure', async () => {
    const store = await seededStore(5, 20);
    const { client, summaries, normals } = mockLlm({
      summary: () =>
        (async function* () {
          yield { type: 'finish', reason: 'stop' } as const;
        })(),
      normal: (call) =>
        call === 1
          ? overflow()
          : (async function* () {
              yield { type: 'text-delta', text: 'ok' } as const;
              yield { type: 'finish', reason: 'stop' } as const;
            })(),
    });
    const runner = createAgentRunner({ llm: client, sessionStore: store });

    await expect(collect(runner.run(request()))).rejects.toMatchObject({
      code: 'agent-context-overflow',
    });
    expect(summaries).toHaveLength(1);
    expect(normals).toHaveLength(1);
    expect(
      (await store.read(sessionId)).find((event) => event.type === 'context.compaction-failed')
        ?.payload,
    ).toMatchObject({ reason: 'compaction-empty' });
  });

  it('is skipped when autoCompact is turned off', async () => {
    const store = await seededStore(6, 1000);
    const { client, summaries } = mockLlm();
    const runner = createAgentRunner({
      llm: client,
      sessionStore: store,
      context: { ...smallWindow, autoCompact: false },
    });

    await expect(collect(runner.run(request()))).rejects.toMatchObject({
      code: 'agent-context-overflow',
    });
    expect(summaries).toHaveLength(0);
  });

  it('does not record anything when the run is cancelled during the summary', async () => {
    const store = await seededStore(6, 1000);
    const controller = new AbortController();
    const { client } = mockLlm({
      summary: () =>
        // eslint-disable-next-line require-yield
        (async function* () {
          controller.abort();
          throw new DOMException('aborted', 'AbortError');
        })(),
    });
    const runner = createAgentRunner({ llm: client, sessionStore: store, context: smallWindow });

    await expect(
      collect(runner.run({ ...request(), signal: controller.signal })),
    ).rejects.toBeDefined();

    const stored = await store.read(sessionId);
    expect(stored.some((event) => event.type === 'context.compacted')).toBe(false);
    expect(stored.some((event) => event.type === 'context.compaction-failed')).toBe(false);
    expect(projectSession(stored).turns.at(-1)?.status).toBe('cancelled');
  });

  it('folds the previous summary into the next one', async () => {
    const store = await seededStore(6, 1000);
    const first = mockLlm();
    await collect(
      createAgentRunner({ llm: first.client, sessionStore: store, context: smallWindow }).run(
        request('第七轮'),
      ),
    );
    // More turns arrive after the first summary.
    await store.append(sessionId, [
      ...seedTurn(8, 1000),
      ...seedTurn(9, 1000),
      ...seedTurn(10, 1000),
    ]);
    const second = mockLlm();
    await collect(
      createAgentRunner({ llm: second.client, sessionStore: store, context: smallWindow }).run(
        request('第十轮'),
      ),
    );

    expect(second.summaries).toHaveLength(1);
    const transcript = textOfRequest(second.summaries[0]!);
    expect(transcript).toContain('此前的摘要');
    expect(transcript).toContain(summaryText);
    expect(transcript).not.toContain('第1轮：');
    const compactions = projectSession(await store.read(sessionId)).compactions;
    expect(compactions).toHaveLength(2);
    expect(compactions[1]!.coveredThroughSequence).toBeGreaterThan(
      compactions[0]!.coveredThroughSequence,
    );
    expect(textOfRequest(second.normals[0]!).split(summaryMessagePrefix)).toHaveLength(2);
  });
});

describe('createContextCompactor', () => {
  it('supports a manual compaction without a current turn and keeps the recent turns', async () => {
    const store = await seededStore(5, 30);
    const { client, summaries } = mockLlm();
    const compactor = createContextCompactor({ llm: client, sessionStore: store });

    const outcome = await compactor.compact({
      sessionId,
      provider: 'mock',
      model: 'test-model',
      trigger: 'manual',
      hasCurrentTurn: false,
      signal: new AbortController().signal,
    });

    expect(outcome).toMatchObject({
      status: 'compacted',
      compaction: { trigger: 'manual', coveredThroughMessageId: 'reply-3' },
    });
    expect(summaries).toHaveLength(1);
    expect((await compactedEvents(store))[0]?.payload).not.toHaveProperty('turnId');
  });

  it('reports nothing to compact for a short session without calling the model', async () => {
    const store = await seededStore(2, 30);
    const { client, summaries } = mockLlm();
    const outcome = await createContextCompactor({ llm: client, sessionStore: store }).compact({
      sessionId,
      provider: 'mock',
      model: 'test-model',
      trigger: 'manual',
      hasCurrentTurn: false,
      signal: new AbortController().signal,
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'nothing-to-compact' });
    expect(summaries).toHaveLength(0);
  });

  it('bounds the summary request by the window share', async () => {
    const store = await seededStore(5, 30);
    const { client, summaries } = mockLlm();
    await createContextCompactor({
      llm: client,
      sessionStore: store,
      context: { defaultWindowTokens: 20_000 },
    }).compact({
      sessionId,
      provider: 'mock',
      model: 'test-model',
      trigger: 'manual',
      hasCurrentTurn: false,
      signal: new AbortController().signal,
    });
    expect(summaries[0]?.maxTokens).toBe(2000);
    expect(summaries[0]?.tools).toBeUndefined();
  });
});
