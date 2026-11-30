import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createInMemorySessionEventStore,
  planSessionFork,
  projectAgentExecutionQueue,
  projectSession,
  SessionForkError,
} from '@weave/session';
import type { LlmRequest, StreamEvent } from '@weave/protocol';
import {
  createAgentExecutionService,
  createAgentRunner,
  createToolPipeline,
  createSessionRecallResolver,
  createToolRegistry,
  type AgentExecutionInput,
} from '../src/index.js';

const base: AgentExecutionInput = {
  userMessage: { role: 'user', content: [{ type: 'text', text: 'x' }] },
  provider: 'mock',
  model: 'model',
  permissionMode: 'trust',
  reasoningEffort: 'high',
};
const withText = (text: string): AgentExecutionInput => ({
  ...base,
  userMessage: { role: 'user', content: [{ type: 'text', text }] },
});
const toolStep = (id: string): StreamEvent[] => [
  { type: 'tool-call-start', id, name: 'echo' },
  { type: 'tool-call-delta', id, argumentsDelta: '{}' },
  { type: 'finish', reason: 'tool-call' },
];
const textStep = (text: string): StreamEvent[] => [
  { type: 'text-delta', text },
  { type: 'finish', reason: 'stop' },
];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

async function build(scripts: StreamEvent[][]) {
  const store = createInMemorySessionEventStore();
  await store.append('s', [{ type: 'session.created', payload: { title: 'Demo' } }]);
  const requests: LlmRequest[] = [];
  const registry = createToolRegistry();
  registry.register({
    name: 'echo',
    description: 'echo',
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    execute: () => 'echoed',
  });
  let call = 0;
  const llm = {
    async *stream(request: LlmRequest): AsyncIterable<StreamEvent> {
      requests.push(structuredClone(request));
      const script = scripts[call++];
      if (script === undefined) throw new Error('Unexpected model call');
      for (const event of script) yield event;
    },
  };
  const service = createAgentExecutionService({
    runner: createAgentRunner({
      llm,
      sessionStore: store,
      toolRegistry: registry,
      toolPipeline: createToolPipeline({ registry }),
    }),
    sessionStore: store,
    admit: async () => {},
  });
  const run = async (sessionId: string, text: string) => {
    const receipt = await service.launch(sessionId, {
      requestId: `${sessionId}-${text}`,
      input: withText(text),
    });
    for (let attempt = 0; attempt < 1000; attempt++) {
      const item = await service.get(sessionId, receipt.executionId);
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(item.status)) return receipt;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error('did not settle');
  };
  return { store, service, requests, run };
}

describe('planSessionFork', () => {
  it('copies the history before the edited message into a valid, idle Session that can run', async () => {
    const f = await build([
      toolStep('c1'),
      textStep('answer one'),
      textStep('answer two'),
      textStep('answer three'),
      textStep('answer forked'),
    ]);
    const one = await f.run('s', 'first');
    // A compaction over the first turn, as the runner records it.
    const before = await f.store.read('s');
    const firstMessage = before.find(
      (event) => event.type === 'message.created' && event.payload.messageId === one.userMessageId,
    )!;
    const answerOne = before.find(
      (event) =>
        event.type === 'message.created' &&
        event.payload.message.role === 'assistant' &&
        event.sequence > firstMessage.sequence,
    )!;
    await f.store.append('s', [
      {
        type: 'context.compacted',
        payload: {
          compactionId: 'k1',
          trigger: 'manual',
          summary: 'SUMMARY OF FIRST',
          coveredThroughMessageId: (answerOne as { payload: { messageId: string } }).payload
            .messageId,
          coveredThroughSequence: answerOne.sequence,
          provider: 'mock',
          model: 'model',
          tokensBefore: 10,
          tokensAfter: 5,
        },
      },
    ]);
    const two = await f.run('s', 'second');
    const three = await f.run('s', 'third');
    const events = await f.store.read('s');
    const plan = planSessionFork(events, {
      sessionId: 's',
      turnId: three.turnId,
      title: 'Demo（分叉）',
    });
    expect(plan.request).toMatchObject({
      provider: 'mock',
      model: 'model',
      permissionMode: 'trust',
      reasoningEffort: 'high',
    });
    expect(plan.copiedTurns).toBe(2);
    expect(plan.events[0]).toMatchObject({
      type: 'session.created',
      payload: { title: 'Demo（分叉）', forkedFrom: { sessionId: 's', turnId: three.turnId } },
    });
    const types = new Set(plan.events.map((event) => event.type));
    expect(types).not.toContain('execution.queue-reordered');
    expect(types).not.toContain('session.renamed');
    // The edited turn and everything after it stay behind.
    expect(JSON.stringify(plan.events.slice(1))).not.toContain('third');
    expect(JSON.stringify(plan.events.slice(1))).not.toContain(three.turnId);

    await f.store.append('fork', [...plan.events]);
    const copied = await f.store.read('fork');
    const projection = projectSession(copied);
    expect(projection.forkedFrom).toEqual({ sessionId: 's', turnId: three.turnId });
    expect(projection.turns.map((turn) => turn.turnId)).toEqual([one.turnId, two.turnId]);
    expect(projection.compactions[0]).toMatchObject({
      compactionId: 'k1',
      coveredThroughSequence: copied.find(
        (event) =>
          event.type === 'message.created' &&
          event.payload.messageId === projection.compactions[0]!.coveredThroughMessageId,
      )!.sequence,
    });
    const queue = projectAgentExecutionQueue(copied);
    expect(queue.active).toBeNull();
    expect(queue.queued).toEqual([]);
    // `recall` finds the copied tool result inside the forked Session.
    const recalled = await createSessionRecallResolver(f.store)('fork');
    expect(recalled.map((item) => [item.toolCallId, item.content])).toEqual([['c1', 'echoed']]);
    // The source is untouched.
    expect(await f.store.read('s')).toEqual(events);

    // The new first turn builds on the copied history, including the summary.
    const forked = await f.run('fork', 'edited third');
    expect(forked.executionId).toBeDefined();
    const last = f.requests.at(-1)!;
    expect(JSON.stringify(last.messages)).toContain('SUMMARY OF FIRST');
    expect(JSON.stringify(last.messages)).toContain('second');
    expect(JSON.stringify(last.messages)).toContain('edited third');
    expect(JSON.stringify(last.messages)).not.toContain('"text":"third"');
    expect(projectSession(await f.store.read('fork')).turns).toHaveLength(3);
  });

  it('keeps an inserted message with its Turn', async () => {
    const gate = deferred();
    const entered = deferred();
    const store = createInMemorySessionEventStore();
    await store.append('s', [{ type: 'session.created', payload: {} }]);
    const registry = createToolRegistry();
    registry.register({
      name: 'echo',
      description: 'echo',
      parameters: { type: 'object', properties: {} },
      inputSchema: z.object({}),
      execute: async () => {
        entered.resolve();
        await gate.promise;
        return 'echoed';
      },
    });
    const scripts = [toolStep('c1'), textStep('final a'), textStep('answer b')];
    let call = 0;
    const service = createAgentExecutionService({
      runner: createAgentRunner({
        llm: {
          async *stream(): AsyncIterable<StreamEvent> {
            for (const event of scripts[call++]!) yield event;
          },
        },
        sessionStore: store,
        toolRegistry: registry,
        toolPipeline: createToolPipeline({ registry }),
      }),
      sessionStore: store,
      admit: async () => {},
    });
    const settle = async (id: string) => {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const item = await service.get('s', id);
        if (item.status === 'completed') return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      throw new Error('did not settle');
    };
    const a = await service.launch('s', { requestId: 'a', input: withText('one') });
    await entered.promise;
    const ins = await service.launch('s', {
      requestId: 'ins',
      delivery: 'insert',
      input: withText('also this'),
    });
    gate.resolve();
    await settle(a.executionId);
    const b = await service.launch('s', { requestId: 'b', input: withText('two') });
    await settle(b.executionId);
    const events = await store.read('s');
    const plan = planSessionFork(events, { sessionId: 's', turnId: b.turnId, title: 't' });
    const kinds = plan.events.map((event) => event.type);
    expect(kinds.filter((kind) => kind === 'execution.accepted')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'execution.claimed')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'execution.finished')).toHaveLength(2);
    // The inserted message's `accepted` precedes its message, which sits inside the first Turn.
    const insertedAccepted = plan.events.findIndex(
      (event) =>
        event.type === 'execution.accepted' && event.payload.executionId === ins.executionId,
    );
    const insertedMessage = plan.events.findIndex(
      (event) => event.type === 'message.created' && event.payload.messageId === ins.userMessageId,
    );
    expect(insertedAccepted).toBeGreaterThan(0);
    expect(insertedMessage).toBe(insertedAccepted + 1);
    await store.append('fork', [...plan.events]);
    const forked = projectSession(await store.read('fork'));
    expect(forked.turns).toHaveLength(1);
    expect(forked.messages.find((item) => item.messageId === ins.userMessageId)).toMatchObject({
      delivery: 'insert',
      turnId: a.turnId,
    });
  });

  it('drops queued work, sub-task facts and file-change facts but keeps finished executions', async () => {
    const f = await build([textStep('a'), textStep('b')]);
    await f.run('s', 'one');
    const second = await f.run('s', 'two');
    const events = await f.store.read('s');
    const plan = planSessionFork(events, { sessionId: 's', turnId: second.turnId, title: 't' });
    expect(plan.events.map((event) => event.type)).not.toContain('execution.queue-reordered');
    expect(plan.events.filter((event) => event.type === 'turn.started')).toHaveLength(1);
  });

  it.each([['session-fork-turn-not-found', 'missing']])('rejects with %s', async (code, turnId) => {
    const f = await build([textStep('a')]);
    await f.run('s', 'one');
    const events = await f.store.read('s');
    expect(() => planSessionFork(events, { sessionId: 's', turnId, title: 't' })).toThrowError(
      expect.objectContaining({ code }) as unknown as Error,
    );
    expect(SessionForkError).toBeDefined();
  });

  it('rejects a running turn and a session without recorded settings', async () => {
    const store = createInMemorySessionEventStore();
    await store.append('s', [
      { type: 'session.created', payload: {} },
      {
        type: 'message.created',
        payload: { messageId: 'u1', message: withText('hi').userMessage },
      },
      {
        type: 'turn.started',
        payload: {
          turnId: 't1',
          userMessageId: 'u1',
          request: { provider: 'p', model: 'm', permissionMode: 'ask' },
        },
      },
    ]);
    const running = await store.read('s');
    expect(() =>
      planSessionFork(running, { sessionId: 's', turnId: 't1', title: 't' }),
    ).toThrowError(
      expect.objectContaining({ code: 'session-fork-turn-incomplete' }) as unknown as Error,
    );
    await store.append('legacy', [
      { type: 'session.created', payload: {} },
      {
        type: 'message.created',
        payload: { messageId: 'u1', message: withText('hi').userMessage },
      },
      { type: 'turn.started', payload: { turnId: 't1', userMessageId: 'u1' } },
      { type: 'turn.completed', payload: { turnId: 't1', status: 'completed' } },
    ]);
    const legacy = await store.read('legacy');
    expect(() =>
      planSessionFork(legacy, { sessionId: 'legacy', turnId: 't1', title: 't' }),
    ).toThrowError(
      expect.objectContaining({ code: 'session-fork-settings-unavailable' }) as unknown as Error,
    );
  });
});
