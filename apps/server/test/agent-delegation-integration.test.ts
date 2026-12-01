import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionEvent } from '@weave/session';
import { startServer } from '../src/main.js';
import { getServerSessionStore } from '../src/runtime.js';

interface ProviderMessage {
  readonly role: string;
  readonly content: string | readonly { readonly type: string; readonly text?: string }[];
}
interface ProviderRequest {
  readonly messages: readonly ProviderMessage[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

function textOf(message: ProviderMessage | undefined): string {
  if (message === undefined) return '';
  return typeof message.content === 'string'
    ? message.content
    : message.content.map((part) => part.text ?? '').join('');
}
const lastUserText = (request: ProviderRequest): string =>
  textOf(request.messages.filter((item) => item.role === 'user').at(-1));
const systemText = (request: ProviderRequest): string =>
  textOf(request.messages.find((item) => item.role === 'system'));
const toolNames = (request: ProviderRequest): string[] =>
  (request.tools ?? []).map((tool) => tool.function.name);
const taskTools = ['agent_spawn', 'agent_status', 'agent_wait', 'agent_cancel'];

function modelReply(
  value: string | { readonly name: string; readonly arguments: object },
): Response {
  const call = typeof value !== 'string';
  const chunk = {
    id: randomUUID(),
    object: 'chat.completion.chunk',
    created: 1,
    model: 'delegation',
    choices: [
      {
        index: 0,
        delta: call
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: randomUUID(),
                  type: 'function',
                  function: { name: value.name, arguments: JSON.stringify(value.arguments) },
                },
              ],
            }
          : { content: value },
        finish_reason: null,
      },
    ],
  };
  const final = {
    ...chunk,
    choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
  };
  return new Response(
    `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(final)}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

interface Launched {
  readonly executionId: string;
  readonly turnId: string;
}

async function withServer(
  script: (prompt: string, step: number) => Response | Promise<Response>,
  run: (context: {
    readonly requests: ProviderRequest[];
    readonly events: (sessionId: string) => Promise<readonly SessionEvent[]>;
    readonly session: () => Promise<string>;
    readonly launch: (
      sessionId: string,
      prompt: string,
      extra?: { readonly delegation?: 'auto' | 'off'; readonly delivery?: 'insert' },
    ) => Promise<Launched & { readonly status: number; readonly body: unknown }>;
    readonly fork: (sessionId: string, turnId: string, text: string) => Promise<Response>;
  }) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'weave-delegation-'));
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  const requests: ProviderRequest[] = [];
  const calls = new Map<string, number>();
  const fakeFetch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as ProviderRequest;
    requests.push(request);
    const prompt = lastUserText(request);
    const step = calls.get(prompt) ?? 0;
    calls.set(prompt, step + 1);
    return script(prompt, step);
  };
  const server = await startServer(0, {
    databaseFile: join(directory, 'state.db'),
    pluginsDirectory: false,
    skillsDirectory: false,
    fetch: fakeFetch,
    environment: {
      WEAVE_LLM_PROVIDERS: JSON.stringify([
        {
          id: 'delegation',
          label: 'Delegation',
          type: 'openai-compatible',
          baseUrl: 'https://fixture.invalid/v1',
          apiKey: 'fixture-only',
          defaultModel: 'delegation',
        },
      ]),
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const send = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const store = getServerSessionStore(server.runtime);
  try {
    await run({
      requests,
      events: (sessionId) => store.read(sessionId),
      async session() {
        const project = (await (
          await send('/projects', {
            name: 'Delegation',
            folderName: 'delegation',
            folderPath: workspace,
          })
        ).json()) as { id: string };
        const created = (await (await send(`/projects/${project.id}/sessions`, {})).json()) as {
          id: string;
        };
        return created.id;
      },
      async launch(sessionId, prompt, extra = {}) {
        const response = await send(`/sessions/${sessionId}/executions`, {
          requestId: randomUUID(),
          input: {
            provider: 'delegation',
            model: 'delegation',
            permissionMode: 'yolo',
            ...(extra.delegation === undefined ? {} : { delegation: extra.delegation }),
            userMessage: { role: 'user', content: [{ type: 'text', text: prompt }] },
          },
          ...(extra.delivery === undefined ? {} : { delivery: extra.delivery }),
        });
        const body = (await response.json()) as Launched;
        return {
          status: response.status,
          body,
          executionId: body.executionId,
          turnId: body.turnId,
        };
      },
      fork: (sessionId, turnId, text) =>
        send(`/sessions/${sessionId}/fork`, {
          requestId: randomUUID(),
          turnId,
          message: { role: 'user', content: [{ type: 'text', text }] },
        }),
    });
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

const poll = { timeout: 20_000 };
const finishedCount = (events: readonly SessionEvent[]) =>
  events.filter((event) => event.type === 'execution.finished').length;
const startedRequests = (events: readonly SessionEvent[]) =>
  events.flatMap((event) => (event.type === 'turn.started' ? [event.payload.request] : []));
const acceptedInputs = (events: readonly SessionEvent[]) =>
  events.flatMap((event) => (event.type === 'execution.accepted' ? [event.payload] : []));

describe('automatic delegation switch end to end', () => {
  it('offers the task tools and the guidance by default, without recording a field', async () => {
    await withServer(
      () => modelReply('done'),
      async ({ requests, events, session, launch }) => {
        const sessionId = await session();
        expect((await launch(sessionId, 'Plain.')).status).toBe(202);
        await expect.poll(async () => finishedCount(await events(sessionId)), poll).toBe(1);
        expect(toolNames(requests[0]!)).toEqual(expect.arrayContaining(taskTools));
        expect(systemText(requests[0]!)).toContain('委派子任务（agent_spawn）：');
        expect(systemText(requests[0]!)).toContain('同时最多运行 4 个，多出的会排队');
        const log = await events(sessionId);
        expect(startedRequests(log)[0]).not.toHaveProperty('delegation');
        expect(acceptedInputs(log)[0]?.input).not.toHaveProperty('delegation');
      },
    );
  });

  it('treats an explicit auto like the default and records it', async () => {
    await withServer(
      () => modelReply('done'),
      async ({ requests, events, session, launch }) => {
        const sessionId = await session();
        expect((await launch(sessionId, 'Explicit.', { delegation: 'auto' })).status).toBe(202);
        await expect.poll(async () => finishedCount(await events(sessionId)), poll).toBe(1);
        expect(toolNames(requests[0]!)).toEqual(expect.arrayContaining(taskTools));
        expect(startedRequests(await events(sessionId))[0]).toMatchObject({ delegation: 'auto' });
      },
    );
  });

  it('withholds the task tools and the guidance when delegation is off, and refuses a forged call', async () => {
    await withServer(
      (prompt, step) =>
        prompt === 'No helpers.' && step === 0
          ? modelReply({ name: 'agent_spawn', arguments: { title: 'T', prompt: 'P' } })
          : modelReply('done'),
      async ({ requests, events, session, launch }) => {
        const sessionId = await session();
        const launched = await launch(sessionId, 'No helpers.', { delegation: 'off' });
        expect(launched.status).toBe(202);
        expect(launched.body).toMatchObject({ input: { delegation: 'off' } });
        await expect.poll(async () => finishedCount(await events(sessionId)), poll).toBe(1);

        const first = requests[0]!;
        for (const name of taskTools) expect(toolNames(first)).not.toContain(name);
        expect(toolNames(first)).toEqual(expect.arrayContaining(['read_file', 'write_file']));
        expect(systemText(first)).not.toContain('委派子任务');

        const log = await events(sessionId);
        const result = log.find(
          (event) => event.type === 'tool-result.created' && event.payload.name === 'agent_spawn',
        );
        expect(result?.type === 'tool-result.created' && result.payload).toMatchObject({
          status: 'failed',
          errorCode: 'tool-not-permitted',
          errorReason: 'run-authority',
        });
        expect(log.some((event) => event.type === 'agent.task.accepted')).toBe(false);
        expect(startedRequests(log)[0]).toMatchObject({ delegation: 'off' });
        expect(acceptedInputs(log)[0]?.input).toMatchObject({ delegation: 'off' });
      },
    );
  });

  it('keeps a queued message and an inserted message on the setting they were sent with', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await withServer(
      async (prompt) => {
        if (prompt === 'Block.') await gate;
        return modelReply('done');
      },
      async ({ requests, events, session, launch }) => {
        const sessionId = await session();
        expect((await launch(sessionId, 'Block.')).status).toBe(202);
        await expect.poll(() => requests.length, poll).toBe(1);
        const queued = await launch(sessionId, 'Queued off.', { delegation: 'off' });
        const inserted = await launch(sessionId, 'Inserted off.', {
          delegation: 'off',
          delivery: 'insert',
        });
        expect([queued.status, inserted.status]).toEqual([202, 202]);
        release();
        await expect
          .poll(async () => finishedCount(await events(sessionId)), poll)
          .toBeGreaterThan(1);

        const log = await events(sessionId);
        const inputs = acceptedInputs(log);
        const byText = (text: string) =>
          inputs.find((accepted) => JSON.stringify(accepted.input.userMessage).includes(text));
        expect(byText('Block.')?.input).not.toHaveProperty('delegation');
        expect(byText('Queued off.')).toMatchObject({
          dispatch: 'queued',
          input: { delegation: 'off' },
          runInput: { delegation: 'off' },
        });
        expect(byText('Inserted off.')?.input).toMatchObject({ delegation: 'off' });

        // The queued message ran with its own setting; the first run kept its tools.
        const queuedRequest = requests.find((request) =>
          lastUserText(request).includes('Queued off.'),
        );
        expect(queuedRequest).toBeDefined();
        for (const name of taskTools) expect(toolNames(queuedRequest!)).not.toContain(name);
        expect(systemText(queuedRequest!)).not.toContain('委派子任务');
        expect(toolNames(requests[0]!)).toEqual(expect.arrayContaining(taskTools));
      },
    );
  });

  it('continues a forked turn with the setting the source turn recorded', async () => {
    await withServer(
      () => modelReply('done'),
      async ({ requests, events, session, launch, fork }) => {
        const sessionId = await session();
        const source = await launch(sessionId, 'Original.', { delegation: 'off' });
        await expect.poll(async () => finishedCount(await events(sessionId)), poll).toBe(1);
        const forked = await fork(sessionId, source.turnId, 'Edited.');
        expect(forked.status).toBe(201);
        const { session: copy } = (await forked.json()) as { session: { id: string } };
        await expect
          .poll(async () => finishedCount(await events(copy.id)), poll)
          .toBeGreaterThan(0);

        const edited = requests.find((request) => lastUserText(request).includes('Edited.'))!;
        for (const name of taskTools) expect(toolNames(edited)).not.toContain(name);
        expect(systemText(edited)).not.toContain('委派子任务');
        expect(startedRequests(await events(copy.id)).at(-1)).toMatchObject({ delegation: 'off' });
      },
    );
  });
});
