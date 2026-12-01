import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/main.js';
import { approvalBrokerService, getServerSessionStore } from '../src/runtime.js';

/** One SSE frame as sent by the Server; `data` is the parsed JSON payload. */
export interface ContractFrame {
  readonly id?: string;
  readonly event: string;
  readonly data: unknown;
}

/** Neutral captures of the real Server HTTP responses that Studio mirrors by hand. */
export interface HttpContractFixtures {
  readonly workspace: Record<string, unknown>;
  readonly execution: Record<string, unknown>;
  readonly queue: Record<string, unknown>;
  readonly approvals: Record<string, unknown>;
  readonly tasks: Record<string, unknown>;
  readonly history: Record<string, unknown>;
  readonly search: Record<string, unknown>;
  readonly commands: Record<string, unknown>;
  readonly git: Record<string, unknown>;
  readonly 'git-log': Record<string, unknown>;
  readonly fork: Record<string, unknown>;
  readonly hooks: Record<string, unknown>;
  readonly agents: Record<string, unknown>;
  readonly taskQueue: Record<string, unknown>;
}

/** Durations vary with the wall clock; the contract only needs a stable number. */
function withStableDurations(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withStableDurations);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === 'durationMs' && typeof child === 'number' ? 1000 : withStableDurations(child),
    ]),
  );
}

/**
 * A forked Session copies its source's executions with their original time (#197), so the
 * source and the copy share `createdAt` and the history API orders them by random event id.
 * Put each such adjacent pair in a fixed order (source title first) so the fixture is stable.
 */
function withStableForkCopies(value: unknown): unknown {
  const page = value as {
    items?: { executionId: string; createdAt: string; sessionTitle: string }[];
  };
  if (!Array.isArray(page.items)) return value;
  const items = [...page.items];
  for (let index = 0; index + 1 < items.length; index++) {
    const [a, b] = [items[index]!, items[index + 1]!];
    if (
      a.executionId === b.executionId &&
      a.createdAt === b.createdAt &&
      a.sessionTitle > b.sessionTitle
    ) {
      items[index] = b;
      items[index + 1] = a;
    }
  }
  return { ...page, items };
}

function parseFrame(text: string): ContractFrame {
  let id: string | undefined;
  let event = 'message';
  const data: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('id: ')) id = line.slice(4);
    else if (line.startsWith('event: ')) event = line.slice(7);
    else if (line.startsWith('data: ')) data.push(line.slice(6));
  }
  return { ...(id === undefined ? {} : { id }), event, data: JSON.parse(data.join('\n')) };
}

const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const timestampPattern = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
const taskCursorPattern = /[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{43}/g;

/**
 * Replaces values that differ on every run (random ids, wall clock, signed
 * cursors, temporary paths, prompt-size token counts) with stable ones that
 * keep their syntax and cross-references, so Studio schemas still validate.
 */
export function neutralizeContract<T>(value: T, temporaryDirectory: string): T {
  const ids = new Map<string, string>();
  const neutralId = (id: string) => {
    let mapped = ids.get(id);
    if (mapped === undefined) {
      mapped = `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`;
      ids.set(id, mapped);
    }
    return mapped;
  };
  const string = (text: string) =>
    text
      .replaceAll(temporaryDirectory, '/contract')
      .replace(uuidPattern, neutralId)
      .replace(timestampPattern, '2026-11-24T00:00:00.000Z')
      .replace(taskCursorPattern, `${'C'.repeat(40)}.${'S'.repeat(43)}`);
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return string(node);
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== 'object' || node === null) return node;
    const entries = Object.entries(node).map(([key, child]) => [key, walk(child)] as const);
    const result: Record<string, unknown> = Object.fromEntries(entries);
    const categories = result.categories;
    if (
      typeof result.windowTokens === 'number' &&
      typeof categories === 'object' &&
      categories !== null
    ) {
      // Prompt size depends on the current system prompt and tool descriptions.
      const fixed = { ...categories, system: 900, tools: 4800 } as Record<string, number>;
      const sent = Object.values(fixed).reduce((sum, count) => sum + count, 0);
      Object.assign(result, {
        categories: fixed,
        sentTokens: sent,
        ratio: sent / result.windowTokens,
      });
    }
    return result;
  };
  return walk(value) as T;
}

function reply(
  value: string | { readonly name: string; readonly arguments: object },
  callId = 'call-contract',
): Response {
  const call = typeof value !== 'string';
  const chunk = {
    id: 'chatcmpl-contract',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'contract',
    choices: [
      {
        index: 0,
        delta: call
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: callId,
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

function lastUserText(body: { messages: { role: string; content: unknown }[] }): string {
  const last = body.messages.filter((message) => message.role === 'user').at(-1);
  if (typeof last?.content === 'string') return last.content;
  // A message with attached context carries extra data parts after the typed text.
  if (Array.isArray(last?.content)) {
    const first = (last.content as { type?: string; text?: string }[]).find(
      (part) => part.type === 'text',
    );
    if (first?.text !== undefined) return first.text;
  }
  return JSON.stringify(last?.content);
}

/** Reads up to `count` SSE frames (or until the stream ends), then cancels the stream. */
async function readFrames(response: Response, count: number): Promise<string[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: string[] = [];
  try {
    while (frames.length < count) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0 && frames.length < count) {
        frames.push(buffer.slice(0, index));
        buffer = buffer.slice(index + 2);
        index = buffer.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel();
  }
  return frames;
}

/**
 * Drives one real Server (HTTP, SQLite, Runtime, Approval broker, Agent tasks)
 * through the first-batch contract scenario and returns the raw responses.
 * Provider output is scripted; every other layer is the production composition.
 */
export async function captureHttpContract(): Promise<HttpContractFixtures> {
  const directory = await mkdtemp(join(tmpdir(), 'weave-http-contract-'));
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  await writeFile(join(workspace, 'notes.txt'), 'contract');
  const gates: (() => void)[] = [];
  const calls = new Map<string, number>();
  const fakeFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as {
      messages: { role: string; content: unknown }[];
    };
    const prompt = lastUserText(body);
    const step = calls.get(prompt) ?? 0;
    calls.set(prompt, step + 1);
    if (prompt.startsWith('block')) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new DOMException('Cancelled', 'AbortError'));
        init?.signal?.addEventListener('abort', abort, { once: true });
        gates.push(resolve);
        if (init?.signal?.aborted) abort();
      });
      return reply('released');
    }
    if (prompt === 'Delegate one review.') {
      if (step === 0)
        return reply({
          name: 'agent_spawn',
          arguments: { title: 'Workspace review', prompt: 'Workspace child.', access: 'workspace' },
        });
      return reply('Delegated.');
    }
    if (prompt === 'Delegate five reviews.') {
      if (step < 5)
        return reply(
          {
            name: 'agent_spawn',
            arguments: { title: `Queued review ${step + 1}`, prompt: `block-child-${step + 1}` },
          },
          `call-queue-${step + 1}`,
        );
      return reply('Delegated five.');
    }
    if (prompt === 'Workspace child.' && step === 0)
      return reply({
        name: 'write_file',
        arguments: { path: 'review.txt', content: 'review' },
      });
    return reply('Done.');
  };
  const server = await startServer(0, {
    databaseFile: join(directory, 'state.db'),
    pluginsDirectory: false,
    skillsDirectory: false,
    fetch: fakeFetch,
    environment: {
      WEAVE_LLM_PROVIDERS: JSON.stringify([
        {
          id: 'contract',
          label: 'Contract',
          type: 'openai-compatible',
          baseUrl: 'https://fixture.invalid/v1',
          apiKey: 'fixture-only',
          defaultModel: 'contract',
        },
      ]),
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const getJson = async (path: string) => {
    const response = await fetch(`${base}${path}`);
    if (response.status !== 200) throw new Error(`${path} ${response.status}`);
    return (await response.json()) as unknown;
  };
  const launch = async (
    sessionId: string,
    text: string,
    contexts?: readonly { readonly kind: string }[],
    extra: { readonly delegation?: 'auto' | 'off' } = {},
  ) => {
    const response = await post(`/sessions/${sessionId}/executions`, {
      requestId: randomUUID(),
      input: {
        provider: 'contract',
        model: 'contract',
        permissionMode: 'ask',
        userMessage: { role: 'user', content: [{ type: 'text', text }] },
        ...(contexts === undefined ? {} : { contexts }),
        ...extra,
      },
    });
    if (response.status !== 202) throw new Error(`launch ${response.status}`);
    return (await response.json()) as { executionId: string };
  };
  const poll = async (check: () => Promise<boolean> | boolean) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for contract scenario state');
  };
  try {
    const store = getServerSessionStore(server.runtime);
    const project = (await (
      await post('/projects', { name: 'Contract', folderName: 'contract', folderPath: workspace })
    ).json()) as { id: string };
    const parent = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    // Parent delegates one workspace task whose child waits on a write approval.
    const delegated = await launch(parent.id, 'Delegate one review.');
    const broker = server.runtime.get(approvalBrokerService);
    await poll(() => broker.list().some((item) => item.status === 'pending'));
    await poll(async () =>
      (await store.read(parent.id)).some((event) => event.type === 'execution.finished'),
    );
    const approvalsStream = await fetch(`${base}/approvals/stream`);
    const approvalFrames = await readFrames(approvalsStream, 1);
    const tasks = await getJson(`/sessions/${parent.id}/tasks`);
    // A model summary of the first message, so the fixture covers `compactions`.
    const firstMessage = (await store.read(parent.id)).find(
      (event) => event.type === 'message.created',
    );
    if (firstMessage?.type !== 'message.created') throw new Error('Missing first message');
    await store.append(parent.id, [
      {
        type: 'context.compacted',
        payload: {
          compactionId: 'compaction-contract',
          trigger: 'auto',
          summary: '用户要求委派一次审查。',
          coveredThroughMessageId: firstMessage.payload.messageId,
          coveredThroughSequence: firstMessage.sequence,
          provider: 'contract',
          model: 'contract',
          tokensBefore: 6000,
          tokensAfter: 800,
          usage: { inputTokens: 500, outputTokens: 30 },
        },
      },
    ]);

    // Second Session: one active (blocked at the provider) and two queued entries.
    const second = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    // The active execution carries a frozen project-tree context so the fixtures cover it.
    await launch(second.id, 'block-one', [{ kind: 'project-tree' }]);
    await poll(() => gates.length === 1);
    await launch(second.id, 'block-two');
    await launch(second.id, 'block-three');
    const queue = await getJson(`/sessions/${second.id}/executions/queue`);
    const queueFrames = await readFrames(
      await fetch(`${base}/sessions/${second.id}/executions/queue/events`),
      1,
    );
    // Live frames: subscribe while the active execution waits at the provider,
    // then release it so the stream carries event and status frames to its end.
    const activeId = (queue as { active: { executionId: string } }).active.executionId;
    const live = await fetch(`${base}/sessions/${second.id}/executions/${activeId}/events`);
    const liveFrames = readFrames(live, 64);
    await new Promise((resolve) => setTimeout(resolve, 100));
    gates[0]!();
    const executionFrames = await liveFrames;
    // Queue promotion is asynchronous: wait until the next entry is running so
    // the Session summary below does not depend on how fast the host promotes it.
    await poll(() => gates.length === 2);
    await poll(async () =>
      (await store.read(second.id)).some((event) => event.type === 'execution.finished'),
    );

    // Edit-and-fork: a third Session with two finished turns, forked at the second.
    const source = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    const firstFork = await launch(source.id, 'First fork question.');
    await poll(
      async () =>
        (
          (await getJson(`/sessions/${source.id}/executions/${firstFork.executionId}`)) as {
            status: string;
          }
        ).status === 'completed',
    );
    const secondFork = (await launch(source.id, 'Second fork question.', undefined, {
      delegation: 'off',
    })) as {
      executionId: string;
      turnId: string;
    };
    await poll(
      async () =>
        (
          (await getJson(`/sessions/${source.id}/executions/${secondFork.executionId}`)) as {
            status: string;
          }
        ).status === 'completed',
    );
    const forkResponse = await post(`/sessions/${source.id}/fork`, {
      requestId: randomUUID(),
      turnId: secondFork.turnId,
      message: { role: 'user', content: [{ type: 'text', text: 'Edited second question.' }] },
    });
    if (forkResponse.status !== 201) throw new Error(`fork ${forkResponse.status}`);
    const forked = (await forkResponse.json()) as {
      session: { id: string };
      execution: { executionId: string };
    };
    await poll(
      async () =>
        (
          (await getJson(
            `/sessions/${forked.session.id}/executions/${forked.execution.executionId}`,
          )) as { status: string }
        ).status === 'completed',
    );
    // The receipt may be captured at any stage; the settled snapshot is deterministic.
    const fork = {
      session: await getJson(`/sessions/${forked.session.id}`),
      execution: await getJson(
        `/sessions/${forked.session.id}/executions/${forked.execution.executionId}`,
      ),
    };

    const taskId = (tasks as { tasks: { taskId: string }[] }).tasks[0]!.taskId;
    const frames = (texts: readonly string[]) => texts.map(parseFrame);
    const captured = {
      workspace: {
        projects: await getJson('/projects'),
        sessionDetail: await getJson(`/sessions/${parent.id}`),
      },
      execution: {
        list: await getJson(`/sessions/${parent.id}/executions`),
        snapshot: await getJson(`/sessions/${second.id}/executions/${activeId}`),
        delegatedSnapshot: await getJson(
          `/sessions/${parent.id}/executions/${delegated.executionId}`,
        ),
        frames: frames(executionFrames),
      },
      queue: { snapshot: queue, frames: frames(queueFrames) },
      approvals: { list: await getJson('/approvals'), frames: frames(approvalFrames) },
      tasks: { tree: tasks, task: await getJson(`/sessions/${parent.id}/tasks/${taskId}`) },
      commands: await getJson('/commands'),
      search: {
        page: await getJson('/search/sessions?q=Delegate%20one'),
        empty: await getJson('/search/sessions?q=no-such-text-anywhere'),
      },
      history: {
        page: withStableDurations(withStableForkCopies(await getJson('/executions'))),
        filtered: withStableDurations(
          withStableForkCopies(
            await getJson(`/executions?projectId=${project.id}&status=queued&limit=5`),
          ),
        ),
      },
      fork,
    };
    // Git panel routes: a fixed-date repository, one commit and one new branch.
    const repository = join(directory, 'repository');
    await mkdir(repository);
    const gitEnvironment = {
      PATH: process.env.PATH ?? '',
      HOME: directory,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    };
    const runGit = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Contract', '-c', 'user.email=contract@example.com', ...args],
        { cwd: repository, env: gitEnvironment, encoding: 'utf8' },
      );
    runGit('init', '-q', '-b', 'main');
    // The Server's own commit runs with the host environment, so the identity lives in the repository.
    runGit('config', 'user.name', 'Contract');
    runGit('config', 'user.email', 'contract@example.com');
    await writeFile(join(repository, 'a.txt'), 'one\n');
    await writeFile(join(repository, 'b.txt'), 'two\n');
    runGit('add', '.');
    runGit('commit', '-q', '-m', 'first');
    runGit('tag', 'v1');
    await writeFile(join(repository, 'a.txt'), 'changed\n');
    await writeFile(join(repository, 'new.txt'), 'new\n');
    const gitProject = (await (
      await post('/projects', { name: 'Git', folderName: 'repository', folderPath: repository })
    ).json()) as { id: string };
    // History routes run before the Server's own commit: the fixed dates keep the ids stable.
    const firstSha = runGit('rev-parse', 'HEAD').trim();
    const gitLog = {
      log: await getJson(`/projects/${gitProject.id}/git/log?limit=50`),
      notRepository: await getJson(`/projects/${project.id}/git/log`),
      files: await getJson(`/projects/${gitProject.id}/git/commits/${firstSha}`),
      file: await getJson(`/projects/${gitProject.id}/git/commits/${firstSha}/file?path=a.txt`),
      failure: (await (
        await fetch(`${base}/projects/${gitProject.id}/git/commits/deadbeef`)
      ).json()) as unknown,
    };
    const gitStatus = await getJson(`/projects/${gitProject.id}/git/status`);
    const notRepository = await getJson(`/projects/${project.id}/git/status`);
    const commitResponse = await post(`/projects/${gitProject.id}/git/commit`, {
      message: 'contract commit',
      paths: ['a.txt'],
    });
    if (commitResponse.status !== 200) throw new Error(`git commit ${commitResponse.status}`);
    // The short id depends on the commit time, which this fixture does not control.
    const commit = { ...((await commitResponse.json()) as object), commit: '0000000' };
    const branchResponse = await post(`/projects/${gitProject.id}/git/branches`, {
      name: 'feat/contract',
    });
    if (branchResponse.status !== 200) throw new Error(`git branch ${branchResponse.status}`);
    const branch = (await branchResponse.json()) as unknown;
    const afterStatus = await getJson(`/projects/${gitProject.id}/git/status`);
    const conflict = await post(`/projects/${gitProject.id}/git/branches`, {
      name: 'feat/contract',
    });
    const failure = (await conflict.json()) as unknown;
    const git = {
      status: gitStatus,
      notRepository,
      commit,
      branch,
      // The commit id depends on the commit time, which this fixture does not control.
      afterStatus: { ...(afterStatus as object), head: 'f'.repeat(40) },
      failure,
    };

    // User Hook configuration: create, list, trial run and a rejected request.
    const hookCreated = (await (
      await post('/settings/hooks', {
        name: '检查',
        event: 'preToolUse',
        matcher: 'git_*',
        command: 'echo done',
      })
    ).json()) as { id: string };
    const hookTested = (await (
      await post(`/settings/hooks/${hookCreated.id}/test`, {})
    ).json()) as {
      input: Record<string, unknown>;
    };
    const hooks = {
      created: hookCreated,
      list: await getJson('/settings/hooks'),
      // The trial run uses the home directory, which differs per machine.
      test: withStableDurations({
        ...hookTested,
        input: { ...hookTested.input, projectDir: '/contract' },
      }),
      invalid: await (await post('/settings/hooks', { event: 'nope' })).json(),
    };

    // Custom Agents: one user definition, one project file and a run that uses it.
    const created = await post('/settings/agents', {
      id: 'reviewer',
      displayName: 'Reviewer',
      description: 'Reads only',
      prompt: 'Review carefully.',
      tools: ['read_file', 'grep'],
    });
    if (created.status !== 201) throw new Error(`agent ${created.status}`);
    await mkdir(join(workspace, '.weave', 'agents'), { recursive: true });
    await writeFile(
      join(workspace, '.weave', 'agents', 'docs.md'),
      '---\ndisplay-name: Docs\ntools: [read_file]\n---\nWrite docs.\n',
    );
    const agentSession = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    const selected = await fetch(`${base}/sessions/${agentSession.id}/agent`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'reviewer' }),
    });
    if (selected.status !== 200) throw new Error(`select agent ${selected.status}`);
    const agentLaunch = await post(`/sessions/${agentSession.id}/executions`, {
      requestId: randomUUID(),
      input: {
        provider: 'contract',
        model: 'contract',
        permissionMode: 'ask',
        agent: { id: 'reviewer' },
        userMessage: { role: 'user', content: [{ type: 'text', text: 'Agent question.' }] },
      },
    });
    if (agentLaunch.status !== 202) throw new Error(`agent launch ${agentLaunch.status}`);
    const agentExecution = (await agentLaunch.json()) as { executionId: string };
    await poll(
      async () =>
        (
          (await getJson(
            `/sessions/${agentSession.id}/executions/${agentExecution.executionId}`,
          )) as { status: string }
        ).status === 'completed',
    );
    const agents = {
      list: await getJson(`/agents?projectId=${project.id}`),
      sessionDetail: await getJson(`/sessions/${agentSession.id}`),
      snapshot: await getJson(
        `/sessions/${agentSession.id}/executions/${agentExecution.executionId}`,
      ),
    };

    // Task queue: five children whose Provider calls stay open. Four run, the fifth waits.
    const queueParent = (await (await post(`/projects/${project.id}/sessions`, {})).json()) as {
      id: string;
    };
    await launch(queueParent.id, 'Delegate five reviews.');
    const treeStatuses = async () =>
      (
        (await getJson(`/sessions/${queueParent.id}/tasks`)) as {
          tasks: { status: string }[];
        }
      ).tasks.map(({ status }) => status);
    await poll(async () => {
      const statuses = await treeStatuses();
      return (
        statuses.length === 5 &&
        statuses.filter((status) => status === 'running').length === 4 &&
        statuses.filter((status) => status === 'queued').length === 1
      );
    });
    const queuedTree = (await getJson(`/sessions/${queueParent.id}/tasks`)) as {
      tasks: { taskId: string; status: string }[];
    };
    const queuedTask = queuedTree.tasks.find(({ status }) => status === 'queued')!;
    const taskQueue = {
      // The revision counts the changes this scenario's polling happened to observe.
      tree: { ...queuedTree, revision: 1 },
      queued: await getJson(`/sessions/${queueParent.id}/tasks/${queuedTask.taskId}`),
    };

    return neutralizeContract(
      { ...captured, git, 'git-log': gitLog, hooks, agents, taskQueue },
      directory,
    );
  } finally {
    for (const release of gates) release();
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
}
