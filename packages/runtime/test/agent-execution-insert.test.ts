import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createInMemorySessionEventStore,
  projectAgentExecutionQueue,
  projectSession,
} from '@weave/session';
import type { LlmRequest, StreamEvent } from '@weave/protocol';
import {
  createAgentExecutionService,
  createAgentRunner,
  createToolPipeline,
  createToolRegistry,
  type AgentExecutionInput,
  type CaptureFiles,
} from '../src/index.js';
import { createHash } from 'node:crypto';

const base: AgentExecutionInput = {
  userMessage: { role: 'user', content: [{ type: 'text', text: 'x' }] },
  provider: 'mock',
  model: 'model',
  permissionMode: 'ask',
};
const withText = (text: string): AgentExecutionInput => ({
  ...base,
  userMessage: { role: 'user', content: [{ type: 'text', text }] },
});
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const toolStep = (id: string): StreamEvent[] => [
  { type: 'tool-call-start', id, name: 'slow' },
  { type: 'tool-call-delta', id, argumentsDelta: '{}' },
  { type: 'finish', reason: 'tool-call' },
];
const textStep = (text: string): StreamEvent[] => [
  { type: 'text-delta', text },
  { type: 'finish', reason: 'stop' },
];
const lastUser = (request: LlmRequest): string =>
  request.messages
    .filter((message) => message.role === 'user')
    .at(-1)
    ?.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('') ?? '';

/** Each model call takes the next script; a script may wait on its gate first. */
interface Script {
  readonly events: StreamEvent[];
  readonly gate?: Promise<void>;
  readonly entered?: ReturnType<typeof deferred>;
}
async function setup(scripts: readonly Script[], captureFiles?: CaptureFiles) {
  const store = createInMemorySessionEventStore();
  await store.append('s', [{ type: 'session.created', payload: {} }]);
  const requests: LlmRequest[] = [];
  const toolGate = deferred();
  const toolEntered = deferred();
  const registry = createToolRegistry();
  let toolRuns = 0;
  registry.register({
    name: 'slow',
    description: 'Waits for the test',
    parameters: { type: 'object', properties: {} },
    inputSchema: z.object({}),
    execute: async () => {
      toolRuns += 1;
      toolEntered.resolve();
      await toolGate.promise;
      return 'done';
    },
  });
  let call = 0;
  const llm = {
    async *stream(
      request: LlmRequest,
      options?: { signal?: AbortSignal },
    ): AsyncIterable<StreamEvent> {
      requests.push(structuredClone(request));
      const script = scripts[call++];
      if (script === undefined) throw new Error('Unexpected model call');
      script.entered?.resolve();
      await Promise.race([
        script.gate,
        new Promise<void>((_yes, no) => {
          if (options?.signal?.aborted) no(options.signal.reason);
          else
            options?.signal?.addEventListener('abort', () => no(options.signal?.reason), {
              once: true,
            });
        }),
      ]);
      for (const event of script.events) yield event;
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
    ...(captureFiles === undefined ? {} : { captureFiles }),
  });
  const settle = async (id: string) => {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const item = await service.get('s', id);
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(item.status)) return item;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error('Execution did not settle');
  };
  const launch = (text: string, delivery?: 'queue' | 'insert') =>
    service.launch('s', {
      requestId: text,
      input: withText(text),
      ...(delivery === undefined ? {} : { delivery }),
    });
  return {
    store,
    service,
    requests,
    toolGate,
    toolEntered,
    toolRuns: () => toolRuns,
    settle,
    launch,
    userTexts: async () =>
      projectSession(await store.read('s'))
        .messages.filter((item) => item.message.role === 'user')
        .map((item) => lastUser({ messages: [item.message] } as unknown as LlmRequest)),
  };
}

describe('insert into the running turn', () => {
  it('joins the Turn only after the tool finishes, before the next model call', async () => {
    const f = await setup([{ events: toolStep('c1') }, { events: textStep('final') }]);
    const a = await f.launch('a');
    const live = await f.service.subscribe('s', a.executionId);
    const seen: string[] = [];
    void (async () => {
      for (const frame of live.initial) if (frame.type === 'event') seen.push(frame.event.type);
      for await (const frame of live.events)
        if (frame.type === 'event') seen.push(frame.event.type);
    })();
    await f.toolEntered.promise;
    const ins = await f.launch('ins', 'insert');
    expect(ins.status).toBe('queued');
    const queue = await f.service.queue('s');
    expect(queue.queued.map((item) => [item.executionId, item.delivery])).toEqual([
      [ins.executionId, 'insert'],
    ]);
    // The tool is still running: nothing was delivered.
    expect(await f.userTexts()).toEqual(['a']);
    expect(f.requests).toHaveLength(1);
    f.toolGate.resolve();
    const done = await f.settle(a.executionId);
    expect(done.status).toBe('completed');
    expect(seen).toContain('message-inserted');
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]!.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(lastUser(f.requests[1]!)).toBe('ins');
    const events = await f.store.read('s');
    const projection = projectSession(events);
    expect(projection.turns).toHaveLength(1);
    const inserted = projection.messages.find((item) => item.messageId === ins.userMessageId);
    expect(inserted).toMatchObject({ turnId: a.turnId, delivery: 'insert' });
    const finished = events.find(
      (event) =>
        event.type === 'execution.finished' && event.payload.executionId === ins.executionId,
    );
    expect(finished?.payload).toMatchObject({
      status: 'completed',
      reason: 'inserted',
      insertedInto: { executionId: a.executionId, turnId: a.turnId },
    });
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(1);
    expect(projectAgentExecutionQueue(events).queued).toEqual([]);
    expect((await f.service.queue('s')).queued).toEqual([]);
  });

  it('delivers the earliest insert first, one per step boundary', async () => {
    const f = await setup([
      { events: toolStep('c1') },
      { events: toolStep('c2') },
      { events: textStep('final') },
    ]);
    const a = await f.launch('a');
    await f.toolEntered.promise;
    await f.launch('first', 'insert');
    await f.launch('second', 'insert');
    f.toolGate.resolve();
    await f.settle(a.executionId);
    expect(f.requests.map(lastUser)).toEqual(['a', 'first', 'second']);
    expect(await f.userTexts()).toEqual(['a', 'first', 'second']);
  });

  it('does not interrupt a tool that is still waiting', async () => {
    const f = await setup([{ events: toolStep('c1') }, { events: textStep('final') }]);
    const a = await f.launch('a');
    await f.toolEntered.promise;
    await f.launch('ins', 'insert');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.toolRuns()).toBe(1);
    expect(f.requests).toHaveLength(1);
    f.toolGate.resolve();
    await f.settle(a.executionId);
    expect(f.toolRuns()).toBe(1);
  });

  it('keeps a missed insert queued and runs it as the next turn exactly once', async () => {
    const entered = deferred();
    const gate = deferred();
    const f = await setup([
      { events: textStep('answer a'), entered, gate: gate.promise },
      { events: textStep('answer ins') },
    ]);
    const a = await f.launch('a');
    await entered.promise;
    const ins = await f.launch('ins', 'insert');
    expect((await f.service.queue('s')).queued[0]?.delivery).toBe('insert');
    gate.resolve();
    await f.settle(a.executionId);
    const result = await f.settle(ins.executionId);
    expect(result.status).toBe('completed');
    expect(f.requests.map(lastUser)).toEqual(['a', 'ins']);
    const events = await f.store.read('s');
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(2);
    const finished = events.filter(
      (event) =>
        event.type === 'execution.finished' && event.payload.executionId === ins.executionId,
    );
    expect(finished).toHaveLength(1);
    expect(finished[0]?.type === 'execution.finished' && finished[0].payload.insertedInto).toBe(
      undefined,
    );
    expect((await f.userTexts()).filter((text) => text === 'ins')).toHaveLength(1);
  });

  it('misses a boundary that already passed when the insert arrives during the final step', async () => {
    const entered = deferred();
    const gate = deferred();
    const f = await setup([
      { events: toolStep('c1') },
      { events: textStep('final a'), entered, gate: gate.promise },
      { events: textStep('answer ins') },
    ]);
    const a = await f.launch('a');
    f.toolGate.resolve();
    await entered.promise;
    const ins = await f.launch('ins', 'insert');
    gate.resolve();
    await f.settle(a.executionId);
    await f.settle(ins.executionId);
    expect(f.requests.map(lastUser)).toEqual(['a', 'a', 'ins']);
    const projection = projectSession(await f.store.read('s'));
    expect(projection.turns).toHaveLength(2);
  });

  it('only joins the run it was admitted behind, not a later one', async () => {
    const entered = deferred();
    const gate = deferred();
    const f = await setup([
      { events: textStep('answer a'), entered, gate: gate.promise },
      { events: toolStep('c1') },
      { events: textStep('answer b') },
      { events: textStep('answer ins') },
    ]);
    const a = await f.launch('a');
    await entered.promise;
    const b = await f.launch('b');
    const ins = await f.launch('ins', 'insert');
    gate.resolve();
    await f.settle(a.executionId);
    await f.toolEntered.promise;
    // `b` is running its tool; `ins` was aimed at `a`, so it stays a plain queued item.
    expect((await f.service.queue('s')).queued.map((item) => item.delivery)).toEqual(['queue']);
    f.toolGate.resolve();
    await f.settle(b.executionId);
    await f.settle(ins.executionId);
    expect(f.requests.map(lastUser)).toEqual(['a', 'b', 'b', 'ins']);
  });

  it('keeps the insert queued when the running turn is stopped', async () => {
    const entered = deferred();
    const f = await setup([
      { events: textStep('never'), entered, gate: new Promise(() => {}) },
      { events: textStep('answer ins') },
    ]);
    const a = await f.launch('a');
    await entered.promise;
    const ins = await f.launch('ins', 'insert');
    await f.service.cancel('s', a.executionId);
    expect((await f.settle(a.executionId)).status).toBe('cancelled');
    expect((await f.settle(ins.executionId)).status).toBe('completed');
    expect(f.requests.map(lastUser)).toEqual(['a', 'ins']);
  });

  it('accepts an insert whose skill list is empty', async () => {
    const f = await setup([{ events: toolStep('c1') }, { events: textStep('final') }]);
    const a = await f.launch('a');
    await f.toolEntered.promise;
    const ins = await f.service.launch('s', {
      requestId: 'ins',
      delivery: 'insert',
      input: { ...withText('ins'), skills: [] },
    });
    expect((await f.service.queue('s')).queued[0]?.delivery).toBe('insert');
    f.toolGate.resolve();
    await f.settle(a.executionId);
    expect(lastUser(f.requests[1]!)).toBe('ins');
    expect(ins.status).toBe('queued');
  });

  it('treats an insert on an idle session as an ordinary run', async () => {
    const f = await setup([{ events: textStep('answer') }]);
    const a = await f.launch('a', 'insert');
    await f.settle(a.executionId);
    const events = await f.store.read('s');
    const accepted = events.find((event) => event.type === 'execution.accepted');
    expect(accepted?.type === 'execution.accepted' && accepted.payload.delivery).toBe(undefined);
  });

  it('rejects skills on an insert and a delivery change on a reused request id', async () => {
    const f = await setup([{ events: textStep('answer') }]);
    await expect(
      f.service.launch('s', {
        requestId: 'k',
        delivery: 'insert',
        input: {
          ...withText('k'),
          skills: [{ id: 'a', instructionSha256: 'a'.repeat(64), bundleSha256: 'b'.repeat(64) }],
        },
      }),
    ).rejects.toMatchObject({ code: 'execution-invalid-input' });
    const a = await f.launch('a');
    await expect(f.launch('a', 'insert')).rejects.toMatchObject({
      code: 'execution-request-conflict',
    });
    await f.settle(a.executionId);
  });

  it('renders captured files of an inserted message and binds them to the Turn', async () => {
    const content = 'unique-inserted-body';
    const f = await setup(
      [{ events: toolStep('c1') }, { events: textStep('final') }],
      async () => ({
        version: 1,
        projectId: 'project',
        rootIdentity: 'a'.repeat(64),
        files: [
          {
            path: 'a.txt',
            encoding: 'utf-8',
            content,
            byteLength: Buffer.byteLength(content),
            sha256: createHash('sha256').update(content).digest('hex'),
            fileIdentity: 'b'.repeat(64),
          },
        ],
      }),
    );
    const a = await f.launch('a');
    await f.toolEntered.promise;
    const ins = await f.service.launch('s', {
      requestId: 'ins',
      delivery: 'insert',
      input: { ...withText('ins'), files: [{ path: 'a.txt' }] },
    });
    f.toolGate.resolve();
    await f.settle(a.executionId);
    expect(JSON.stringify(f.requests[1]!.messages)).toContain(content);
    const projection = projectSession(await f.store.read('s'));
    expect(
      projection.messages.find((item) => item.messageId === ins.userMessageId)?.fileAttachments,
    ).toMatchObject([{ path: 'a.txt' }]);
  });

  it('survives a restart as a durable fact and is never executed twice', async () => {
    const entered = deferred();
    const f = await setup([{ events: textStep('never'), entered, gate: new Promise(() => {}) }]);
    const a = await f.launch('a');
    await entered.promise;
    const ins = await f.launch('ins', 'insert');
    const copied = createInMemorySessionEventStore();
    await copied.append(
      's',
      (await f.store.read('s')).map(({ type, payload }) => ({ type, payload })),
    );
    const restarted = createAgentExecutionService({
      sessionStore: copied,
      admit: async () => {},
      runner: {
        run() {
          throw new Error('Never rerun');
        },
      },
    });
    await restarted.recover(['s']);
    expect((await restarted.get('s', a.executionId)).status).toBe('interrupted');
    const recovered = await restarted.get('s', ins.executionId);
    expect(recovered.status).toBe('interrupted');
    expect(recovered.input.userMessage.content).toEqual(withText('ins').userMessage.content);
    expect((await restarted.queue('s')).queued).toEqual([]);
    f.service.closeSync();
    await f.service.drain();
  });
});
