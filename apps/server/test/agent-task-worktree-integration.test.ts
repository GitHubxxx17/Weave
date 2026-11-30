import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLlmProviderRegistry } from '@weave/llm';
import { agentTaskSpawnInputSchema } from '@weave/protocol';
import {
  createAgentExecutionService,
  createAgentTaskService,
  getBoundTaskExecutionPort,
} from '@weave/runtime';
import { createInMemoryProjectStore } from '@weave/workspace';
import { afterEach, expect, it } from 'vitest';
import { createAgentTaskHost } from '../src/agent-task-composition.js';
import { createAgentTaskWorkspaceBindings } from '../src/agent-task-workspace.js';
import { createProjectFolderAuthority } from '../src/project-folder-authority.js';
import {
  createServerAgentRunner,
  createServerRuntime,
  disposeServerPlugins,
  getServerSessionStore,
} from '../src/runtime.js';
import { createTaskWorktreeManager } from '../src/task-worktrees.js';
import { createWorkspaceRootResolver } from '../src/workspace-root.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd, encoding: 'utf8' },
  );
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function fixture(options: { git: boolean }) {
  const directory = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'weave-wt-int-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const folderPath = join(directory, 'project');
  await mkdir(folderPath);
  await writeFile(join(folderPath, 'tracked.txt'), 'tracked\n');
  if (options.git) {
    git(folderPath, 'init', '-q', '-b', 'main');
    git(folderPath, 'add', '.');
    git(folderPath, 'commit', '-q', '-m', 'init');
    await writeFile(join(folderPath, 'dirty.txt'), 'uncommitted\n');
  }
  const registry = createLlmProviderRegistry();
  let childCalls = 0;
  let parentCalls = 0;
  const childSawFiles: string[] = [];
  registry.register({
    id: 'test',
    label: 'Test',
    type: 'mock',
    client: {
      async *stream(request) {
        const isChild = request.messages.some(
          (message) =>
            message.role === 'user' &&
            message.content.some((part) => part.type === 'text' && part.text === 'Edit a file.'),
        );
        if (isChild) {
          if (childCalls++ === 0) {
            childSawFiles.push(JSON.stringify(request.messages));
            yield { type: 'tool-call-start', id: 'write', name: 'write_file' };
            yield {
              type: 'tool-call-delta',
              id: 'write',
              argumentsDelta: JSON.stringify({ path: 'out.txt', content: 'from child' }),
            };
            yield { type: 'finish', reason: 'tool-call' };
          } else {
            yield { type: 'text-delta', text: 'Child done.' };
            yield { type: 'finish', reason: 'stop' };
          }
        } else if (parentCalls++ === 0) {
          yield { type: 'tool-call-start', id: 'spawn', name: 'agent_spawn' };
          yield {
            type: 'tool-call-delta',
            id: 'spawn',
            argumentsDelta: JSON.stringify({
              title: 'Edit',
              prompt: 'Edit a file.',
              access: 'workspace',
              isolation: 'worktree',
            }),
          };
          yield { type: 'finish', reason: 'tool-call' };
        } else {
          yield { type: 'text-delta', text: 'Parent continues.' };
          yield { type: 'finish', reason: 'stop' };
        }
      },
    },
  });
  const runtime = createServerRuntime({
    providerSettings: { registry, providers: registry.list(), defaultProvider: 'test' },
  });
  const projects = createInMemoryProjectStore();
  const project = await projects.createProject({ name: 'Test', folderName: 'test', folderPath });
  const folders = createProjectFolderAuthority(projects);
  const workspace = createAgentTaskWorkspaceBindings(
    folders,
    createWorkspaceRootResolver(projects),
  );
  await runtime.start();
  cleanup.push(async () => {
    folders.closeSync();
    await disposeServerPlugins(runtime);
    await runtime.stop();
  });
  const store = getServerSessionStore(runtime);
  await store.append('root', [{ type: 'session.created', payload: {} }]);
  await projects.attachSession(project.id, 'root');
  const spawnResults: unknown[] = [];
  runtime.serverHost.hostTools().register({
    name: 'agent_spawn',
    description: 'Starts an independent task',
    parameters: {},
    inputSchema: agentTaskSpawnInputSchema,
    execute: async (input, context) => {
      try {
        const receipt = await tasks.spawn(input, context);
        spawnResults.push(receipt);
        return JSON.stringify(receipt);
      } catch (error) {
        spawnResults.push(error);
        throw error;
      }
    },
  });
  const runner = await createServerAgentRunner(runtime, {
    agentTaskWorkspace: workspace,
    resolveWorkspaceRoot: createWorkspaceRootResolver(projects),
    skillsDirectory: false as const,
  });
  const execution = createAgentExecutionService({
    runner,
    sessionStore: store,
    admit: async () => {},
  });
  const worktrees = createTaskWorktreeManager({ directory: join(directory, 'data', 'worktrees') });
  const tasks = createAgentTaskService({
    sessionStore: store,
    execution: getBoundTaskExecutionPort(execution),
    host: createAgentTaskHost({
      sessionStore: store,
      projectStore: projects,
      projectFolders: folders,
      workspace,
      worktrees,
    }),
  });
  await execution.launch('root', {
    requestId: 'parent',
    input: {
      provider: 'test',
      model: 'test',
      permissionMode: 'yolo',
      userMessage: { role: 'user', content: [{ type: 'text', text: 'Delegate.' }] },
    },
  });
  return { folderPath, worktrees, tasks, project, spawnResults, childSawFiles, store };
}

it(
  'runs a worktree child in its own checkout and leaves the Project folder untouched',
  { timeout: 60_000 },
  async () => {
    const f = await fixture({ git: true });
    await expect
      .poll(() => f.tasks.snapshot('root')[0]?.status, { timeout: 40_000 })
      .toBe('completed');
    const view = f.tasks.snapshot('root')[0]!;
    expect(view).toMatchObject({ access: 'workspace', isolation: 'worktree' });
    const [worktree] = await f.worktrees.list();
    expect(worktree?.meta.taskId).toBe(view.taskId);
    expect(await readFile(join(worktree!.workspaceRoot, 'out.txt'), 'utf8')).toBe('from child');
    expect(await exists(join(f.folderPath, 'out.txt'))).toBe(false);
    expect(await exists(join(worktree!.workspaceRoot, 'dirty.txt'))).toBe(false);
    expect(await readFile(join(f.folderPath, 'dirty.txt'), 'utf8')).toBe('uncommitted\n');
    const changes = await f.worktrees.changes(worktree!);
    expect(changes.files).toEqual([{ path: 'out.txt', status: 'added' }]);
    expect(changes.diffStat).toContain('out.txt');
    const accepted = (await f.store.read('root')).find(
      (event) => event.type === 'agent.task.accepted',
    );
    expect(accepted?.type === 'agent.task.accepted' && accepted.payload.isolation).toBe('worktree');
  },
);

it('refuses worktree isolation in a folder that is not a Git repository', async () => {
  const f = await fixture({ git: false });
  await expect.poll(() => f.spawnResults.length, { timeout: 40_000 }).toBe(1);
  expect(f.spawnResults[0]).toMatchObject({
    code: 'agent-task-isolation-unavailable',
    message: expect.stringContaining('不是 Git 仓库'),
  });
  expect(f.tasks.snapshot('root')).toEqual([]);
  expect(await f.worktrees.list()).toEqual([]);
});
