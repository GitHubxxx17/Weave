import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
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
const userText = (request: ProviderRequest): string =>
  textOf(request.messages.find((item) => item.role === 'user'));
const systemText = (request: ProviderRequest): string =>
  textOf(request.messages.find((item) => item.role === 'system'));
const toolNames = (request: ProviderRequest): string[] =>
  (request.tools ?? []).map((tool) => tool.function.name);

function modelReply(
  value: string | { readonly name: string; readonly arguments: object },
): Response {
  const call = typeof value !== 'string';
  const chunk = {
    id: randomUUID(),
    object: 'chat.completion.chunk',
    created: 1,
    model: 'agents',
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

type Script = (prompt: string, step: number) => Response | Promise<Response>;

async function withServer(
  script: Script,
  run: (context: {
    readonly base: string;
    readonly workspace: string;
    readonly requests: ProviderRequest[];
    readonly events: (sessionId: string) => Promise<readonly SessionEvent[]>;
    readonly post: (path: string, body: unknown) => Promise<Response>;
    readonly put: (path: string, body: unknown) => Promise<Response>;
    readonly project: () => Promise<{ readonly projectId: string; readonly sessionId: string }>;
    readonly launch: (
      sessionId: string,
      prompt: string,
      agent?: { readonly id: string },
    ) => Promise<Response>;
  }) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'weave-custom-agents-'));
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  const requests: ProviderRequest[] = [];
  const calls = new Map<string, number>();
  const fakeFetch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as ProviderRequest;
    requests.push(request);
    const prompt = userText(request);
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
          id: 'agents',
          label: 'Agents',
          type: 'openai-compatible',
          baseUrl: 'https://fixture.invalid/v1',
          apiKey: 'fixture-only',
          defaultModel: 'agents',
        },
      ]),
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const store = getServerSessionStore(server.runtime);
  try {
    await run({
      base,
      workspace,
      requests,
      events: (sessionId) => store.read(sessionId),
      post: (path, body) => send('POST', path, body),
      put: (path, body) => send('PUT', path, body),
      async project() {
        const project = (await (
          await send('POST', '/projects', {
            name: 'Agents',
            folderName: 'agents',
            folderPath: workspace,
          })
        ).json()) as { id: string };
        const session = (await (
          await send('POST', `/projects/${project.id}/sessions`, {})
        ).json()) as { id: string };
        return { projectId: project.id, sessionId: session.id };
      },
      launch: (sessionId, prompt, agent) =>
        send('POST', `/sessions/${sessionId}/executions`, {
          requestId: randomUUID(),
          input: {
            provider: 'agents',
            model: 'agents',
            permissionMode: 'yolo',
            ...(agent === undefined ? {} : { agent }),
            userMessage: { role: 'user', content: [{ type: 'text', text: prompt }] },
          },
        }),
    });
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

const reader = {
  id: 'reader',
  displayName: 'Reader',
  description: 'Reads only',
  prompt: 'EXTRA-AGENT-PROMPT',
  tools: ['read_file', 'grep'],
};

const poll = { timeout: 20_000 };
const finished = (events: readonly SessionEvent[]) =>
  events.some((event) => event.type === 'execution.finished');

describe('custom Agents end to end', () => {
  it('limits tools, appends the prompt last and records the Agent in the snapshot', async () => {
    await withServer(
      (prompt, step) =>
        prompt === 'Try to write.' && step === 0
          ? modelReply({ name: 'write_file', arguments: { path: 'x.txt', content: 'c' } })
          : modelReply('done'),
      async ({ base, workspace, requests, events, post, put, project, launch }) => {
        expect((await post('/settings/agents', reader)).status).toBe(201);
        const { sessionId } = await project();
        const selected = await put(`/sessions/${sessionId}/agent`, { agentId: 'reader' });
        expect(((await selected.json()) as { agentId?: string }).agentId).toBe('reader');
        expect((await launch(sessionId, 'Try to write.', { id: 'reader' })).status).toBe(202);
        await expect.poll(async () => finished(await events(sessionId)), poll).toBe(true);

        const first = requests[0]!;
        expect(toolNames(first)).toEqual(expect.arrayContaining(['read_file', 'grep']));
        for (const name of ['write_file', 'edit_file', 'run_command', 'agent_spawn'])
          expect(toolNames(first)).not.toContain(name);
        expect(systemText(first).trimEnd().endsWith('EXTRA-AGENT-PROMPT')).toBe(true);
        expect(systemText(first)).toContain('环境：');

        const log = await events(sessionId);
        const result = log.find(
          (event) => event.type === 'tool-result.created' && event.payload.name === 'write_file',
        );
        expect(result?.type === 'tool-result.created' && result.payload.status).toBe('failed');
        expect(await readdir(workspace)).toEqual([]);

        const tools = (await (await fetch(`${base}/agents/tools`)).json()) as {
          tools: { name: string; readOnly: boolean }[];
        };
        expect(tools.tools).toContainEqual(
          expect.objectContaining({ name: 'read_file', readOnly: true }),
        );
        expect(tools.tools.map((tool) => tool.name)).toContain('agent_spawn');
        const listed = (await (await fetch(`${base}/agents`)).json()) as {
          agents: { id: string; digest: string }[];
        };
        const started = log.find((event) => event.type === 'turn.started');
        expect(started?.type === 'turn.started' && started.payload.request?.agent).toEqual({
          id: 'reader',
          digest: listed.agents.find((agent) => agent.id === 'reader')!.digest,
        });
        const detail = (await (await fetch(`${base}/sessions/${sessionId}`)).json()) as {
          agentId?: string;
        };
        expect(detail.agentId).toBe('reader');
        expect(log.filter((event) => event.type === 'agent.selected')).toHaveLength(1);
      },
    );
  });

  it('runs the default Agent unchanged when none is selected', async () => {
    await withServer(
      () => modelReply('hello'),
      async ({ requests, events, project, launch }) => {
        const { sessionId } = await project();
        expect((await launch(sessionId, 'Plain.')).status).toBe(202);
        await expect.poll(async () => finished(await events(sessionId)), poll).toBe(true);
        expect(toolNames(requests[0]!)).toEqual(
          expect.arrayContaining(['write_file', 'read_file', 'agent_spawn']),
        );
        expect(systemText(requests[0]!)).not.toContain('自定义 Agent');
        const started = (await events(sessionId)).find((event) => event.type === 'turn.started');
        expect(started?.type === 'turn.started' && started.payload.request?.agent).toBeUndefined();
      },
    );
  });

  it('refuses an execution that names an unknown Agent', async () => {
    await withServer(
      () => modelReply('hello'),
      async ({ project, launch }) => {
        const { sessionId } = await project();
        const response = await launch(sessionId, 'Hi.', { id: 'missing' });
        expect(response.status).toBe(400);
      },
    );
  });

  it('runs a spawned child as the named Agent with the intersection of tools', async () => {
    await withServer(
      (prompt, step) => {
        if (prompt === 'Delegate.') {
          if (step === 0)
            return modelReply({
              name: 'agent_spawn',
              arguments: {
                title: 'Read',
                prompt: 'Child as reader.',
                access: 'workspace',
                agent: 'reader',
              },
            });
          if (step === 1)
            return modelReply({
              name: 'agent_spawn',
              arguments: { title: 'Plain', prompt: 'Child plain.', access: 'workspace' },
            });
          if (step === 2)
            return modelReply({
              name: 'agent_spawn',
              arguments: { title: 'Ghost', prompt: 'Child ghost.', agent: 'ghost' },
            });
          return modelReply('parent done');
        }
        return modelReply('child done');
      },
      async ({ requests, events, post, project, launch }) => {
        await post('/settings/agents', reader);
        const { sessionId } = await project();
        expect((await launch(sessionId, 'Delegate.')).status).toBe(202);
        await expect
          .poll(
            async () => (await events(sessionId)).filter((e) => e.type === 'agent.task.settled'),
            poll,
          )
          .toHaveLength(2);
        await expect.poll(async () => finished(await events(sessionId)), poll).toBe(true);

        const accepted = (await events(sessionId)).filter(
          (event) => event.type === 'agent.task.accepted',
        );
        expect(accepted).toHaveLength(2);
        const asReader = accepted.find((event) => event.payload.title === 'Read')!;
        expect(asReader.payload.settings.agent?.id).toBe('reader');
        expect(asReader.payload.tools.map((tool) => tool.name).sort()).toEqual([
          'grep',
          'read_file',
        ]);
        const plain = accepted.find((event) => event.payload.title === 'Plain')!;
        expect(plain.payload.settings.agent).toBeUndefined();
        expect(plain.payload.tools.map((tool) => tool.name)).toContain('write_file');

        const childRequest = requests.find((request) => userText(request) === 'Child as reader.')!;
        expect(toolNames(childRequest).sort()).toEqual(['grep', 'read_file']);
        expect(systemText(childRequest).trimEnd().endsWith('EXTRA-AGENT-PROMPT')).toBe(true);
        const plainRequest = requests.find((request) => userText(request) === 'Child plain.')!;
        expect(toolNames(plainRequest)).toContain('write_file');
        expect(systemText(plainRequest)).not.toContain('EXTRA-AGENT-PROMPT');

        // The parent's catalog of Agent ids is part of its prompt, and a ghost id is refused as a result.
        expect(systemText(requests[0]!)).toContain('- reader：Reader');
        const ghost = (await events(sessionId)).find(
          (event) =>
            event.type === 'tool-result.created' &&
            event.payload.content.includes('agent-task-agent-unavailable'),
        );
        expect(ghost).toBeDefined();
        expect(requests.some((request) => userText(request) === 'Child ghost.')).toBe(false);
      },
    );
  });

  it('cannot widen a parent run: a child Agent only gets tools the parent still has', async () => {
    await withServer(
      (prompt, step) => {
        if (prompt === 'Narrow delegate.') {
          return step === 0
            ? modelReply({
                name: 'agent_spawn',
                arguments: {
                  title: 'Wide',
                  prompt: 'Wide child.',
                  access: 'workspace',
                  agent: 'wide',
                },
              })
            : modelReply('parent done');
        }
        return modelReply('child done');
      },
      async ({ requests, events, post, project, launch }) => {
        await post('/settings/agents', {
          id: 'parent-agent',
          displayName: 'Parent',
          tools: ['agent_spawn', 'read_file', 'grep'],
        });
        // `wide` lists tools the parent Agent does not have; the child still cannot use them.
        await post('/settings/agents', {
          id: 'wide',
          displayName: 'Wide',
          tools: ['read_file', 'write_file', 'run_command'],
        });
        const { sessionId } = await project();
        expect((await launch(sessionId, 'Narrow delegate.', { id: 'parent-agent' })).status).toBe(
          202,
        );
        await expect
          .poll(
            async () => (await events(sessionId)).filter((e) => e.type === 'agent.task.settled'),
            poll,
          )
          .toHaveLength(1);
        await expect.poll(async () => finished(await events(sessionId)), poll).toBe(true);
        const child = requests.find((request) => userText(request) === 'Wide child.')!;
        expect(toolNames(child)).toEqual(['read_file']);
      },
    );
  });

  it('lists project files over user definitions and reports invalid files', async () => {
    await withServer(
      () => modelReply('ok'),
      async ({ base, workspace, post, project, events, launch }) => {
        await post('/settings/agents', reader);
        await post('/settings/agents', { id: 'user-only', displayName: 'User only' });
        const directory = join(workspace, '.weave', 'agents');
        await mkdir(directory, { recursive: true });
        await writeFile(
          join(directory, 'reader.md'),
          '---\nname: reader\ndisplay-name: Project Reader\ntools: [read_file]\n---\nPROJECT-PROMPT\n',
        );
        await writeFile(join(directory, 'broken.md'), '---\ntoolz: read_file\n---\nx\n');
        const { projectId, sessionId } = await project();
        const listed = (await (await fetch(`${base}/agents?projectId=${projectId}`)).json()) as {
          agents: {
            id: string;
            source: string;
            path?: string;
            overridesUser?: boolean;
            displayName: string;
          }[];
          invalid: { path: string; message: string }[];
        };
        expect(listed.agents.map((agent) => agent.id)).toEqual(['reader', 'user-only']);
        expect(listed.agents.find((agent) => agent.id === 'reader')).toMatchObject({
          source: 'project',
          path: '.weave/agents/reader.md',
          overridesUser: true,
          displayName: 'Project Reader',
        });
        expect(listed.invalid).toEqual([
          { path: '.weave/agents/broken.md', message: expect.stringContaining('toolz') },
        ]);
        expect(listed.agents.find((agent) => agent.id === 'user-only')?.source).toBe('user');

        expect((await launch(sessionId, 'Project run.', { id: 'reader' })).status).toBe(202);
        await expect.poll(async () => finished(await events(sessionId)), poll).toBe(true);
        const user = await (await fetch(`${base}/agents`)).json();
        expect((user as { agents: { id: string }[] }).agents).toHaveLength(2);
      },
    );
  });

  it('fails a queued execution whose Agent definition changed after it was accepted', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await withServer(
      async (prompt) => {
        if (prompt === 'First.') await gate;
        return modelReply('ok');
      },
      async ({ events, post, put, project, launch, requests }) => {
        await post('/settings/agents', reader);
        const { sessionId } = await project();
        expect((await launch(sessionId, 'First.', { id: 'reader' })).status).toBe(202);
        await expect.poll(() => requests.length, poll).toBe(1);
        expect((await launch(sessionId, 'Second.', { id: 'reader' })).status).toBe(202);
        expect(
          (await put('/settings/agents/reader', { ...reader, prompt: 'CHANGED' })).status,
        ).toBe(200);
        release();
        await expect
          .poll(
            async () =>
              (await events(sessionId)).filter((event) => event.type === 'execution.finished'),
            poll,
          )
          .toHaveLength(2);
        expect(requests.some((request) => userText(request) === 'Second.')).toBe(false);
        const statuses = (await events(sessionId))
          .filter((event) => event.type === 'execution.finished')
          .map((event) => event.type === 'execution.finished' && event.payload.status);
        expect(statuses).toEqual(['completed', 'failed']);
      },
    );
  });
});
