import { randomUUID } from 'node:crypto';
import {
  createAgentRunner,
  createAgentToolAuthority,
  createApprovalBroker,
  createToolPipeline,
  createToolRegistry,
  type ToolPermissionMode,
} from '@weave/runtime';
import { createInMemorySessionEventStore, type NewSessionEvent } from '@weave/session';
import { describe, expect, it, vi } from 'vitest';
import { TaskChangesError, type TaskChangesService } from '../src/task-changes.js';
import { createTaskChangesTools } from '../src/task-changes-tools.js';

const root = 'root';
const taskId = randomUUID();

function fakeService(overrides: Partial<TaskChangesService> = {}) {
  const service = {
    list: vi.fn(async () => ({
      taskId,
      branch: 'weave/task-12345678',
      projectId: 'p',
      files: [{ path: 'a.txt', status: 'modified' }],
      filesTruncated: false,
      diffStat: ' a.txt | 1 +\n',
    })),
    diff: vi.fn(),
    apply: vi.fn(async () => ({
      status: 'applied' as const,
      branch: 'weave/task-12345678',
      files: [{ path: 'a.txt', status: 'modified' }],
      filesTruncated: false,
    })),
    discard: vi.fn(async () => undefined),
    plannedPaths: vi.fn(async () => ['a.txt']),
    ...overrides,
  };
  return service satisfies TaskChangesService;
}

async function run(
  service: TaskChangesService,
  mode: ToolPermissionMode,
  tool: 'agent_apply_task_changes' | 'agent_discard_task_changes',
  options: { approve?: boolean } = {},
) {
  const store = createInMemorySessionEventStore();
  await store.append(root, [{ type: 'session.created', payload: {} }]);
  const tools = createTaskChangesTools({ service, sessionStore: store });
  const registry = createToolRegistry();
  registry.register(tools.apply);
  registry.register(tools.discard);
  const broker = createApprovalBroker();
  const approvals: { summary: string; inputSummary: unknown }[] = [];
  broker.subscribe(({ type, request }) => {
    if (type !== 'approval.created') return;
    approvals.push({ summary: request.summary, inputSummary: request.inputSummary });
    queueMicrotask(() =>
      options.approve === false
        ? broker.reject(request.approvalId)
        : broker.approve(request.approvalId),
    );
  });
  const executionIdentity = {
    executionId: randomUUID(),
    turnId: randomUUID(),
    userMessageId: randomUUID(),
  };
  const token = createAgentToolAuthority({
    identity: { sessionId: root, ...executionIdentity },
    registry,
    ownerOf: () => 'core',
  });
  let step = 0;
  const runner = createAgentRunner({
    sessionStore: store,
    toolRegistry: registry,
    toolPipeline: createToolPipeline({ registry, approvalBroker: broker }),
    llm: {
      async *stream() {
        if (step++ === 0) {
          yield { type: 'tool-call-start', id: 'call', name: tool };
          yield {
            type: 'tool-call-delta',
            id: 'call',
            argumentsDelta: JSON.stringify({ taskId }),
          };
          yield { type: 'finish', reason: 'tool-call' };
        } else {
          yield { type: 'text-delta', text: 'Done' };
          yield { type: 'finish', reason: 'stop' };
        }
      },
    },
  });
  const results: { content: string; status?: string }[] = [];
  try {
    for await (const event of runner.run({
      sessionId: root,
      provider: 'mock',
      model: 'test',
      permissionMode: mode,
      toolAuthority: token,
      executionIdentity,
      userMessage: { role: 'user', content: [{ type: 'text', text: 'Go.' }] },
    })) {
      if (event.type === 'tool-result') results.push({ content: event.result.content });
    }
    return { results, approvals, events: await store.read(root) };
  } finally {
    await store.close();
  }
}

describe('agent_apply_task_changes', () => {
  it('asks in ask mode, shows the files and applies after approval', async () => {
    const service = fakeService();
    const { results, approvals } = await run(service, 'ask', 'agent_apply_task_changes');
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      inputSummary: { taskId, branch: 'weave/task-12345678', files: [{ path: 'a.txt' }] },
    });
    expect(service.apply).toHaveBeenCalledTimes(1);
    expect(JSON.parse(results[0]!.content)).toMatchObject({ status: 'applied' });
  });

  it('does not apply when the approval is rejected', async () => {
    const service = fakeService();
    await run(service, 'ask', 'agent_apply_task_changes', { approve: false });
    expect(service.apply).not.toHaveBeenCalled();
  });

  it('applies without asking in trust mode when no changed path is sensitive', async () => {
    const service = fakeService();
    const { approvals } = await run(service, 'trust', 'agent_apply_task_changes');
    expect(approvals).toEqual([]);
    expect(service.apply).toHaveBeenCalledTimes(1);
  });

  it.each(['package.json', '.github/workflows/ci.yml', '.env', '.git/hooks/pre-commit'])(
    'asks in trust mode when a changed file is %s',
    async (path) => {
      const service = fakeService({ plannedPaths: vi.fn(async () => ['src/a.ts', path]) });
      const { approvals } = await run(service, 'trust', 'agent_apply_task_changes');
      expect(approvals).toHaveLength(1);
      expect(approvals[0]?.inputSummary).toMatchObject({ reason: 'sensitive-path' });
      expect(service.apply).toHaveBeenCalledTimes(1);
    },
  );

  it('asks in trust mode when the changed paths cannot be read', async () => {
    const service = fakeService({
      plannedPaths: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const { approvals } = await run(service, 'trust', 'agent_apply_task_changes');
    expect(approvals).toHaveLength(1);
  });

  it('applies without asking in yolo mode even for sensitive files', async () => {
    const service = fakeService({ plannedPaths: vi.fn(async () => ['package.json']) });
    const { approvals } = await run(service, 'yolo', 'agent_apply_task_changes');
    expect(approvals).toEqual([]);
    expect(service.apply).toHaveBeenCalledTimes(1);
  });

  it('hands the Session and the Turn to the safe-undo capture', async () => {
    const appended: NewSessionEvent[] = [];
    const service = fakeService({
      apply: vi.fn(async (_root, _task, options) => {
        await options?.capture?.append([
          {
            type: 'workspace.file-write-intent',
            payload: {
              snapshotId: 's',
              turnId: options.capture.turnId,
              toolCallId: options.capture.toolCallId,
              rootIdentity: 'r',
              path: 'a.txt',
            },
          },
        ]);
        return { status: 'applied' as const, branch: 'b', files: [], filesTruncated: false };
      }),
    });
    const { events } = await run(service, 'yolo', 'agent_apply_task_changes');
    appended.push(...events.filter((event) => event.type === 'workspace.file-write-intent'));
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ payload: { toolCallId: 'call' } });
  });

  it('returns the conflicting files as a result the model can read', async () => {
    const service = fakeService({
      apply: vi.fn(async () => {
        throw new TaskChangesError('task-changes-conflict', 'conflict', ['a.txt']);
      }),
    });
    const { results } = await run(service, 'yolo', 'agent_apply_task_changes');
    expect(JSON.parse(results[0]!.content)).toEqual({
      status: 'conflict',
      message: 'conflict',
      conflicts: ['a.txt'],
    });
  });

  it('returns other refusals as an error result', async () => {
    const service = fakeService({
      apply: vi.fn(async () => {
        throw new TaskChangesError('task-changes-not-settled', '子任务还没有结束');
      }),
    });
    const { results } = await run(service, 'yolo', 'agent_apply_task_changes');
    expect(JSON.parse(results[0]!.content)).toEqual({
      status: 'error',
      code: 'task-changes-not-settled',
      message: '子任务还没有结束',
    });
  });
});

describe('agent_discard_task_changes', () => {
  it('asks in ask and trust mode, and not in yolo mode', async () => {
    for (const [mode, asked] of [
      ['ask', 1],
      ['trust', 1],
      ['yolo', 0],
    ] as const) {
      const service = fakeService();
      const { approvals, results } = await run(service, mode, 'agent_discard_task_changes');
      expect(approvals).toHaveLength(asked);
      expect(service.discard).toHaveBeenCalledWith(root, taskId);
      expect(JSON.parse(results[0]!.content)).toEqual({ status: 'discarded', taskId });
    }
  });

  it('does not discard when the approval is rejected', async () => {
    const service = fakeService();
    await run(service, 'ask', 'agent_discard_task_changes', { approve: false });
    expect(service.discard).not.toHaveBeenCalled();
  });
});
