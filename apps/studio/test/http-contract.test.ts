import { afterEach, describe, expect, it, vi } from 'vitest';
import commandsFixture from '../../../test/fixtures/http-contract/commands.json';
import approvalsFixture from '../../../test/fixtures/http-contract/approvals.json';
import agentsFixture from '../../../test/fixtures/http-contract/agents.json';
import executionFixture from '../../../test/fixtures/http-contract/execution.json';
import gitFixture from '../../../test/fixtures/http-contract/git.json';
import gitLogFixture from '../../../test/fixtures/http-contract/git-log.json';
import hooksFixture from '../../../test/fixtures/http-contract/hooks.json';
import historyFixture from '../../../test/fixtures/http-contract/history.json';
import searchFixture from '../../../test/fixtures/http-contract/search.json';
import queueFixture from '../../../test/fixtures/http-contract/queue.json';
import forkFixture from '../../../test/fixtures/http-contract/fork.json';
import tasksFixture from '../../../test/fixtures/http-contract/tasks.json';
import taskQueueFixture from '../../../test/fixtures/http-contract/taskQueue.json';
import workspaceFixture from '../../../test/fixtures/http-contract/workspace.json';
import { createHook, deleteHook, listHooks, trialRunHook } from '../src/features/hooks/hook-api.js';
import { fetchCommands } from '../src/features/commands/command-api.js';
import { fetchAgents } from '../src/features/agents/agent-api.js';
import {
  getAgentExecution,
  listAgentExecutions,
  observeAgentExecution,
} from '../src/features/agent/agent-execution-client.js';
import {
  getExecutionQueue,
  observeExecutionQueue,
} from '../src/features/agent/agent-queue-client.js';
import {
  subscribeApprovals,
  type ApprovalRequest,
} from '../src/features/approvals/approval-api.js';
import {
  GitApiError,
  commitGitChanges,
  createGitBranchRequest,
  fetchGitCommitFileContents,
  fetchGitCommitFiles,
  fetchGitLog,
  fetchGitStatus,
} from '../src/features/git/git-api.js';
import { forkSession } from '../src/features/fork/fork-api.js';
import { listExecutionHistory } from '../src/features/history/history-api.js';
import { searchSessions, searchUrl } from '../src/features/search/search-api.js';
import { getAgentTask, getAgentTaskTree } from '../src/features/tasks/task-api.js';
import { createWorkspaceApi } from '../src/features/workspace/workspace-api.js';

/**
 * Studio mirrors the Server HTTP contract by hand (it imports no `@weave/*`
 * package). The JSON files under test/fixtures/http-contract are
 * neutralized captures of the real Server, kept current by a Server test. The
 * real Studio clients below parse them, so a field renamed, added or removed on
 * either side fails here instead of at runtime.
 */
interface Frame {
  readonly id?: string;
  readonly event: string;
  readonly data: unknown;
}
const frameText = (frames: readonly Frame[]): string =>
  frames
    .map(
      (frame) =>
        `${frame.id === undefined ? '' : `id: ${frame.id}\n`}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`,
    )
    .join('');
const sse = (frames: readonly Frame[]): Response =>
  new Response(frameText(frames), { headers: { 'Content-Type': 'text/event-stream' } });

const snapshot = executionFixture.snapshot;
const sessionId = snapshot.sessionId;
const parentId = workspaceFixture.sessionDetail.id;
const queueSessionId = queueFixture.snapshot.sessionId;
const task = tasksFixture.task;

type Routes = Record<string, () => Response>;
function serve(extra: Routes = {}): void {
  const routes: Routes = {
    '/projects?includeArchived=false': () => Response.json(workspaceFixture.projects),
    [`/sessions/${parentId}`]: () => Response.json(workspaceFixture.sessionDetail),
    [`/sessions/${parentId}/executions`]: () => Response.json(executionFixture.list),
    [`/sessions/${sessionId}/executions/${snapshot.executionId}`]: () => Response.json(snapshot),
    [`/sessions/${sessionId}/executions/${snapshot.executionId}/events?after=${encodeURIComponent(
      executionFixture.frames[0]!.id!,
    )}`]: () => sse(executionFixture.frames as Frame[]),
    [`/sessions/${queueSessionId}/executions/queue`]: () => Response.json(queueFixture.snapshot),
    [`/sessions/${queueSessionId}/executions/queue/events`]: () =>
      sse(queueFixture.frames as Frame[]),
    '/commands': () => Response.json(commandsFixture),
    '/approvals/stream': () => sse(approvalsFixture.frames as Frame[]),
    [`/sessions/${parentId}/tasks`]: () => Response.json(tasksFixture.tree),
    [`/sessions/${parentId}/tasks/${task.taskId}`]: () => Response.json(task),
    '/executions': () => Response.json(historyFixture.page),
    [searchUrl({ q: searchFixture.page.query })]: () => Response.json(searchFixture.page),
    [searchUrl({ q: searchFixture.empty.query })]: () => Response.json(searchFixture.empty),
    [`/executions?limit=5&projectId=${historyFixture.filtered.items[0]!.projectId}&status=queued`]:
      () => Response.json(historyFixture.filtered),
    ...extra,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const route = routes[String(input)];
      if (route === undefined) throw new Error(`Unexpected Studio request: ${String(input)}`);
      return route();
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

describe('Studio schemas parse the real Server responses', () => {
  it('projects, session lists and session detail', async () => {
    serve();
    const api = createWorkspaceApi();
    const projects = await api.listProjects();
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects[0]!.sessions.length).toBeGreaterThan(1);
    const detail = await api.getSession(parentId);
    expect(detail.id).toBe(parentId);
    expect(detail.messages.length).toBeGreaterThan(0);
  });

  it('custom Agent list, Session selection and the Agent in an execution snapshot', async () => {
    const agentSnapshot = agentsFixture.snapshot;
    const projectId = workspaceFixture.projects.projects[0]!.id;
    serve({
      [`/agents?projectId=${projectId}`]: () => Response.json(agentsFixture.list),
      [`/sessions/${agentsFixture.sessionDetail.id}`]: () =>
        Response.json(agentsFixture.sessionDetail),
      [`/sessions/${agentSnapshot.sessionId}/executions/${agentSnapshot.executionId}`]: () =>
        Response.json(agentSnapshot),
    });
    const list = await fetchAgents(projectId);
    expect(list.agents.map((agent) => [agent.id, agent.source])).toEqual([
      ['docs', 'project'],
      ['reviewer', 'user'],
    ]);
    const detail = await createWorkspaceApi().getSession(agentsFixture.sessionDetail.id);
    expect(detail.agentId).toBe('reviewer');
    // The Turn snapshot records which definition ran; the request input only names the Agent.
    expect(detail.turns[0]?.request?.agent).toEqual({
      id: 'reviewer',
      digest: list.agents.find((agent) => agent.id === 'reviewer')!.digest,
    });
    const loaded = await getAgentExecution(agentSnapshot.sessionId, agentSnapshot.executionId);
    expect(loaded.input.agent).toEqual({ id: 'reviewer' });
  });

  it('execution list, snapshot and event/status frames', async () => {
    serve();
    expect((await listAgentExecutions(parentId)).map((entry) => entry.status)).toEqual([
      'completed',
    ]);
    const loaded = await getAgentExecution(sessionId, snapshot.executionId);
    expect(loaded.status).toBe('completed');
    const first = executionFixture.frames[0]!;
    expect(first.event).toBe('snapshot');
    const running = (first.data as { snapshot: unknown }).snapshot as typeof snapshot;
    const events: string[] = [];
    const statuses: string[] = [];
    await observeAgentExecution(running, {
      onEvent: (event) => events.push(event.type),
      onStatus: (frame) => statuses.push(frame.status),
    });
    expect(events).toEqual(['text-delta', 'completed']);
    expect(statuses).toEqual(['completed']);
  });

  it('fork response: the new Session, its provenance and the settled first execution', async () => {
    const sourceId = forkFixture.session.forkedFrom.sessionId;
    serve({
      [`/sessions/${sourceId}/fork`]: () =>
        Response.json(
          { session: forkFixture.session, execution: forkFixture.execution },
          { status: 201 },
        ),
    });
    const result = await forkSession(sourceId, {
      requestId: 'r',
      turnId: forkFixture.session.forkedFrom.turnId,
      message: { role: 'user', content: [{ type: 'text', text: 'Edited second question.' }] },
    });
    expect(result.session.forkedFrom).toEqual(forkFixture.session.forkedFrom);
    expect(result.session.title).toMatch(/（分叉）$/);
    expect(result.execution.sessionId).toBe(result.session.id);
    expect(result.session.messages.filter((message) => message.role === 'user')).toHaveLength(2);
  });

  it('queue snapshot and queue frames', async () => {
    serve();
    const queue = await getExecutionQueue(queueSessionId);
    expect(queue.active?.status).toBe('running');
    expect(queue.queued.map((entry) => entry.preview)).toEqual(['block-two', 'block-three']);
    const controller = new AbortController();
    const seen: number[] = [];
    await observeExecutionQueue(
      queueSessionId,
      (state) => {
        seen.push(state.queued.length);
        controller.abort();
      },
      { signal: controller.signal },
    ).catch(() => undefined);
    expect(seen).toEqual([2]);
  });

  it('approval list entries and the approval SSE snapshot frame', async () => {
    serve();
    const received: (readonly ApprovalRequest[])[] = [];
    const controller = new AbortController();
    await subscribeApprovals(
      {
        onSnapshot: (approvals) => {
          received.push(approvals);
          controller.abort();
        },
        onUpdate: () => undefined,
      },
      { signal: controller.signal },
    );
    expect(received).toHaveLength(1);
    expect(received[0]).toHaveLength(1);
    expect(received[0]![0]).toMatchObject({ toolName: 'write_file', status: 'pending' });
    expect(approvalsFixture.list.approvals).toHaveLength(1);
  });

  it('task tree and task view', async () => {
    serve();
    const tree = await getAgentTaskTree(parentId);
    expect(tree.tasks.map((entry) => entry.taskId)).toEqual([task.taskId]);
    expect(tree.tasks[0]!.pendingApprovalCount).toBe(1);
    expect((await getAgentTask(parentId, task.taskId)).taskId).toBe(task.taskId);
  });

  it('queued task tree: four running children and one waiting in place 1', async () => {
    const queueRoot = taskQueueFixture.tree.rootSessionId;
    const queued = taskQueueFixture.queued;
    serve({
      [`/sessions/${queueRoot}/tasks`]: () => Response.json(taskQueueFixture.tree),
      [`/sessions/${queueRoot}/tasks/${queued.taskId}`]: () => Response.json(queued),
    });
    const tree = await getAgentTaskTree(queueRoot);
    expect(tree.tasks.map((entry) => [entry.status, entry.queuePosition])).toEqual([
      ['queued', 1],
      ['running', undefined],
      ['running', undefined],
      ['running', undefined],
      ['running', undefined],
    ]);
    expect(await getAgentTask(queueRoot, queued.taskId)).toMatchObject({
      status: 'queued',
      queuePosition: 1,
    });
  });
});

describe('execution history responses', () => {
  it('parse the real page, its sub-task rows and a filtered page', async () => {
    serve();
    const page = await listExecutionHistory({});
    expect(page.items.map((entry) => entry.status)).toEqual([
      'completed',
      'completed',
      'completed',
      'queued',
      'running',
      'completed',
      'completed',
    ]);
    const delegated = page.items.at(-1)!;
    expect(delegated.children).toHaveLength(1);
    expect(delegated.children[0]).toMatchObject({ title: 'Workspace review', status: 'running' });
    const filtered = await listExecutionHistory({
      limit: 5,
      projectId: historyFixture.filtered.items[0]!.projectId,
      status: 'queued',
    });
    expect(filtered.items.map((entry) => entry.status)).toEqual(['queued']);
  });
});

describe('command list response', () => {
  it('parses the built-in actions and /review, each with its qualified name', async () => {
    serve();
    const commands = await fetchCommands();
    expect(
      commands.map((command) => [command.qualifiedName, command.source, command.kind]),
    ).toEqual([
      ['compact', 'builtin', 'action'],
      ['status', 'builtin', 'action'],
      ['review', 'builtin', 'prompt'],
    ]);
    expect(commands[2]!.prompt).toContain('$ARGUMENTS');
  });

  it('rejects an entry that lost its source', async () => {
    const broken = structuredClone(commandsFixture) as { commands: Record<string, unknown>[] };
    delete broken.commands[0]!.source;
    serve({ '/commands': () => Response.json(broken) });
    await expect(fetchCommands()).rejects.toMatchObject({ code: 'command-invalid-response' });
  });
});

describe('session search responses', () => {
  it('parse the real hits (ids, structured ranges) and the empty page', async () => {
    serve();
    const page = await searchSessions({ q: searchFixture.page.query });
    expect(page.mode).toBe('fts5');
    const [entry] = page.results;
    expect(entry!.hits[0]).toMatchObject({
      kind: 'user',
      snippet: { text: 'Delegate one review.' },
    });
    expect(entry!.hits[0]!.messageId).toBeDefined();
    expect(entry!.hits[0]!.turnId).toBeDefined();
    expect(entry!.hits[0]!.snippet.ranges).toEqual([{ start: 0, end: 12 }]);
    expect((await searchSessions({ q: searchFixture.empty.query })).results).toEqual([]);
  });

  it('rejects a hit that carries markup instead of structured ranges', async () => {
    const broken = structuredClone(searchFixture.page) as {
      results: { hits: { snippet: Record<string, unknown> }[] }[];
    };
    broken.results[0]!.hits[0]!.snippet.html = '<mark>Delegate</mark>';
    serve({ [searchUrl({ q: searchFixture.page.query })]: () => Response.json(broken) });
    await expect(searchSessions({ q: searchFixture.page.query })).rejects.toThrow();
  });
});

describe('Studio Git client parses the real Server Git responses', () => {
  it('status, commit, branch creation and a branch error', async () => {
    let statusCalls = 0;
    serve({
      '/projects/p-git/git/status': () => Response.json(gitFixture.status),
      '/projects/p-plain/git/status': () => Response.json(gitFixture.notRepository),
      '/projects/p-after/git/status': () => {
        statusCalls += 1;
        return Response.json(gitFixture.afterStatus);
      },
      '/projects/p-git/git/commit': () => Response.json(gitFixture.commit),
      '/projects/p-git/git/branches': () => Response.json(gitFixture.branch),
      '/projects/p-dup/git/branches': () => Response.json(gitFixture.failure, { status: 409 }),
    });

    const status = await fetchGitStatus('p-git');
    expect(status).toMatchObject({ isRepository: true, branch: 'main', upstream: null });
    expect(status.isRepository && status.entries.map((entry) => entry.kind)).toEqual([
      'changed',
      'untracked',
    ]);
    expect(await fetchGitStatus('p-plain')).toEqual({ isRepository: false });
    const after = await fetchGitStatus('p-after');
    expect(after.isRepository && after.branch).toBe('feat/contract');
    expect(statusCalls).toBe(1);
    expect(await commitGitChanges('p-git', { message: 'contract commit' })).toMatchObject({
      summary: 'contract commit',
      branch: 'main',
    });
    expect(await createGitBranchRequest('p-git', 'feat/contract')).toBe('feat/contract');
    await expect(createGitBranchRequest('p-dup', 'feat/contract')).rejects.toMatchObject({
      code: 'git-branch-exists',
      status: 409,
    });
    await expect(createGitBranchRequest('p-dup', 'x')).rejects.toBeInstanceOf(GitApiError);
  });

  it('rejects a status response whose entry lost a field', async () => {
    serve({
      '/projects/p-bad/git/status': () =>
        Response.json({
          ...gitFixture.status,
          entries: [{ path: 'a.txt', kind: 'changed' }],
        }),
    });
    await expect(fetchGitStatus('p-bad')).rejects.toMatchObject({ code: 'git-invalid' });
  });
});

describe('Studio Git history client parses the real Server history responses', () => {
  it('log, commit files, file contents, a non-repository and an unknown commit', async () => {
    const sha = gitLogFixture.log.commits[0]!.sha;
    serve({
      '/projects/p-git/git/log?limit=50': () => Response.json(gitLogFixture.log),
      '/projects/p-plain/git/log': () => Response.json(gitLogFixture.notRepository),
      [`/projects/p-git/git/commits/${sha}`]: () => Response.json(gitLogFixture.files),
      [`/projects/p-git/git/commits/${sha}/file?path=a.txt`]: () =>
        Response.json(gitLogFixture.file),
      '/projects/p-git/git/commits/deadbeef': () =>
        Response.json(gitLogFixture.failure, { status: 404 }),
    });

    const log = await fetchGitLog('p-git', { limit: 50 });
    expect(log.isRepository && log.commits[0]).toMatchObject({
      subject: 'first',
      authorName: 'Contract',
      refs: [
        { name: 'HEAD', kind: 'head' },
        { name: 'main', kind: 'branch' },
        { name: 'v1', kind: 'tag' },
      ],
    });
    expect(log.isRepository && log.hasMore).toBe(false);
    expect(await fetchGitLog('p-plain')).toEqual({ isRepository: false });
    const files = await fetchGitCommitFiles('p-git', sha);
    expect(files.isRepository && files.files.map((file) => file.path)).toEqual(['a.txt', 'b.txt']);
    const file = await fetchGitCommitFileContents('p-git', sha, 'a.txt');
    expect(file).toMatchObject({ oldContent: null, newContent: 'one\n', truncated: false });
    await expect(fetchGitCommitFiles('p-git', 'deadbeef')).rejects.toMatchObject({
      code: 'git-commit-not-found',
      status: 404,
    });
  });

  it('rejects a commit that lost a field and an unknown ref kind', async () => {
    const broken = structuredClone(gitLogFixture.log) as {
      commits: Record<string, unknown>[];
    };
    delete broken.commits[0]!.authoredAt;
    serve({ '/projects/p-bad/git/log': () => Response.json(broken) });
    await expect(fetchGitLog('p-bad')).rejects.toMatchObject({ code: 'git-invalid' });

    const unknownKind = structuredClone(gitLogFixture.log) as {
      commits: { refs: { kind: string }[] }[];
    };
    unknownKind.commits[0]!.refs[0]!.kind = 'stash';
    serve({ '/projects/p-kind/git/log': () => Response.json(unknownKind) });
    await expect(fetchGitLog('p-kind')).rejects.toMatchObject({ code: 'git-invalid' });
  });
});

describe('contract drift is rejected', () => {
  it('rejects a history row with an unknown or missing field', async () => {
    const renamed = structuredClone(historyFixture.page) as {
      items: Record<string, unknown>[];
    };
    renamed.items[0]!.state = 'queued';
    serve({ '/executions': () => Response.json(renamed) });
    await expect(listExecutionHistory({})).rejects.toThrow();
    const missing = structuredClone(historyFixture.page) as { items: Record<string, unknown>[] };
    delete missing.items[0]!.turnId;
    serve({ '/executions': () => Response.json(missing) });
    await expect(listExecutionHistory({})).rejects.toThrow();
  });

  it('rejects an execution snapshot with an unknown field', async () => {
    serve({
      [`/sessions/${sessionId}/executions/${snapshot.executionId}`]: () =>
        Response.json({ ...snapshot, renamedField: true }),
    });
    await expect(getAgentExecution(sessionId, snapshot.executionId)).rejects.toThrow();
  });

  it('rejects a queue snapshot missing a required field', async () => {
    const { scheduler: _scheduler, ...broken } = queueFixture.snapshot;
    void _scheduler;
    serve({ [`/sessions/${queueSessionId}/executions/queue`]: () => Response.json(broken) });
    await expect(getExecutionQueue(queueSessionId)).rejects.toThrow();
  });

  it('rejects a task view with a renamed field', async () => {
    const { status: _status, ...rest } = task;
    void _status;
    serve({
      [`/sessions/${parentId}/tasks/${task.taskId}`]: () =>
        Response.json({ ...rest, state: 'running' }),
    });
    await expect(getAgentTask(parentId, task.taskId)).rejects.toThrow();
  });

  it('rejects a project list whose session lost a required field', async () => {
    const projects = structuredClone(workspaceFixture.projects) as {
      projects: { sessions: Record<string, unknown>[] }[];
    };
    delete projects.projects[0]!.sessions[0]!.title;
    serve({ '/projects?includeArchived=false': () => Response.json(projects) });
    await expect(createWorkspaceApi().listProjects()).rejects.toThrow();
  });
});

describe('user Hook settings contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parses what the real Server sends for the Hook routes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (input.endsWith('/test')) return Promise.resolve(Response.json(hooksFixture.test));
        if (method === 'GET') return Promise.resolve(Response.json(hooksFixture.list));
        if (method === 'DELETE') return Promise.resolve(Response.json({ deleted: true }));
        const failing = (init?.body as string).includes('nope');
        return Promise.resolve(
          failing
            ? Response.json(hooksFixture.invalid, { status: 400 })
            : Response.json(hooksFixture.created, { status: 201 }),
        );
      }),
    );
    expect(await listHooks()).toEqual(hooksFixture.list.hooks);
    const draft = {
      name: '检查',
      event: 'preToolUse' as const,
      matcher: 'git_*',
      command: 'echo done',
      timeoutSeconds: 10,
      onError: 'allow' as const,
      enabled: true,
    };
    expect(await createHook(draft)).toEqual(hooksFixture.created);
    expect(await trialRunHook(hooksFixture.created.id)).toMatchObject({
      exitCode: 0,
      stdout: 'done\n',
      outcome: 'ok',
    });
    await expect(deleteHook(hooksFixture.created.id)).resolves.toBeUndefined();
    await expect(createHook({ ...draft, name: 'nope' })).rejects.toMatchObject({
      code: 'user-hook-invalid',
    });
  });
});
