import { randomUUID } from 'node:crypto';
import { agentTaskSpawnInputSchema, type AgentTaskView } from '@weave/protocol';
import { createInMemorySessionEventStore } from '@weave/session';
import { describe, expect, it, vi } from 'vitest';
import { createAgentRunner } from '../src/agent-runner.js';
import { boundAgentTaskEnvelope } from '../src/agent-task-result.js';
import { AgentTaskError } from '../src/agent-task-service.js';
import { agentTaskRequestDigest } from '../src/agent-task-reconcile.js';
import { createAgentTaskTools } from '../src/agent-task-tools.js';
import { createAgentToolAuthority } from '../src/agent-tool-authority.js';
import { createToolPipeline } from '../src/tool-pipeline.js';
import { createToolRegistry } from '../src/tool-registry.js';

describe('agent_spawn isolation input', () => {
  it('accepts shared and worktree, defaults to no isolation', () => {
    const base = { title: 'T', prompt: 'P' };
    expect(agentTaskSpawnInputSchema.parse(base).isolation).toBeUndefined();
    expect(
      agentTaskSpawnInputSchema.parse({ ...base, access: 'workspace', isolation: 'worktree' })
        .isolation,
    ).toBe('worktree');
    expect(
      agentTaskSpawnInputSchema.parse({ ...base, access: 'workspace', isolation: 'shared' })
        .isolation,
    ).toBe('shared');
  });

  it('requires workspace access for a worktree', () => {
    expect(
      agentTaskSpawnInputSchema.safeParse({ title: 'T', prompt: 'P', isolation: 'worktree' })
        .success,
    ).toBe(false);
    expect(
      agentTaskSpawnInputSchema.safeParse({
        title: 'T',
        prompt: 'P',
        access: 'read-only',
        isolation: 'worktree',
      }).success,
    ).toBe(false);
    expect(
      agentTaskSpawnInputSchema.safeParse({ title: 'T', prompt: 'P', isolation: 'other' }).success,
    ).toBe(false);
  });

  it('keeps the request digest of shared tasks unchanged', () => {
    const input = { title: 'T', prompt: 'P', access: 'workspace' as const };
    expect(agentTaskRequestDigest({ ...input, isolation: 'shared' })).toBe(
      agentTaskRequestDigest(input),
    );
    expect(agentTaskRequestDigest({ ...input, isolation: 'worktree' })).not.toBe(
      agentTaskRequestDigest(input),
    );
  });
});

describe('agent task tools with worktrees', () => {
  const root = 'root';
  const executionIdentity = {
    executionId: randomUUID(),
    turnId: randomUUID(),
    userMessageId: randomUUID(),
  };

  function view(
    taskId: string,
    isolation: boolean,
    status: AgentTaskView['status'],
  ): AgentTaskView {
    const childSessionId = randomUUID();
    return {
      taskId,
      rootSessionId: root,
      parentSessionId: root,
      parentTurnId: executionIdentity.turnId,
      childSessionId,
      childExecutionId: randomUUID(),
      childTurnId: randomUUID(),
      title: 'Task',
      access: 'workspace',
      ...(isolation ? { isolation: 'worktree' as const } : {}),
      permissionMode: 'ask',
      acceptedAt: '2026-11-30T00:00:00.000Z',
      status,
      resultKind: 'none',
      preview: '',
      previewTruncated: false,
      pendingApprovalIds: [],
      pendingApprovalCount: 0,
    } as AgentTaskView;
  }

  async function run(
    tools: ReturnType<typeof createAgentTaskTools>,
    calls: readonly (readonly [string, string, object])[],
  ) {
    const registry = createToolRegistry();
    for (const tool of Object.values(tools)) registry.register(tool);
    const token = createAgentToolAuthority({
      identity: { sessionId: root, ...executionIdentity },
      registry,
      ownerOf: () => 'core',
    });
    const store = createInMemorySessionEventStore();
    await store.append(root, [{ type: 'session.created', payload: {} }]);
    let step = 0;
    const runner = createAgentRunner({
      sessionStore: store,
      toolRegistry: registry,
      toolPipeline: createToolPipeline({ registry }),
      llm: {
        async *stream() {
          if (step++ === 0) {
            for (const [id, name, args] of calls) {
              yield { type: 'tool-call-start', id, name };
              yield { type: 'tool-call-delta', id, argumentsDelta: JSON.stringify(args) };
            }
            yield { type: 'finish', reason: 'tool-call' };
          } else {
            yield { type: 'text-delta', text: 'Done' };
            yield { type: 'finish', reason: 'stop' };
          }
        },
      },
    });
    const results: unknown[] = [];
    try {
      for await (const event of runner.run({
        sessionId: root,
        provider: 'mock',
        model: 'test',
        permissionMode: 'yolo',
        toolAuthority: token,
        executionIdentity,
        userMessage: { role: 'user', content: [{ type: 'text', text: 'Go.' }] },
      })) {
        if (event.type === 'tool-result')
          results.push({ id: event.result.toolCallId, body: JSON.parse(event.result.content) });
      }
    } finally {
      await store.close();
    }
    return results as { id: string; body: Record<string, unknown> }[];
  }

  it('lists the changes of settled worktree tasks only', async () => {
    const worktreeTask = randomUUID();
    const sharedTask = randomUUID();
    const runningTask = randomUUID();
    const envelope = boundAgentTaskEnvelope({
      tasks: [
        view(worktreeTask, true, 'completed'),
        view(sharedTask, false, 'completed'),
        view(runningTask, true, 'running'),
      ],
      cursor: 'c',
    });
    const summarize = vi.fn(async (_root: string, taskId: string) => ({
      taskId,
      branch: 'weave/task-12345678',
      files: [{ path: 'a.txt', status: 'added' }],
      filesTruncated: false,
      diffStat: ' a.txt | 1 +\n',
    }));
    const tools = createAgentTaskTools({
      service: { spawn: vi.fn(), requestCancel: vi.fn() },
      observer: { status: vi.fn(() => envelope), wait: vi.fn(async () => envelope) },
      worktrees: { summarize },
    });
    const [status] = await run(tools, [['s', 'agent_status', { limit: 16 }]]);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledWith(root, worktreeTask);
    expect(status!.body.worktrees).toEqual([
      {
        taskId: worktreeTask,
        branch: 'weave/task-12345678',
        files: [{ path: 'a.txt', status: 'added' }],
        filesTruncated: false,
        diffStat: ' a.txt | 1 +\n',
      },
    ]);
  });

  it('still answers when the change list cannot be read', async () => {
    const taskId = randomUUID();
    const envelope = boundAgentTaskEnvelope({
      tasks: [view(taskId, true, 'completed')],
      cursor: 'c',
    });
    const tools = createAgentTaskTools({
      service: { spawn: vi.fn(), requestCancel: vi.fn() },
      observer: { status: vi.fn(() => envelope), wait: vi.fn(async () => envelope) },
      worktrees: {
        summarize: async () => {
          throw new Error('git failed');
        },
      },
    });
    const [status] = await run(tools, [['s', 'agent_status', { taskIds: [taskId] }]]);
    expect(status!.body).toEqual(JSON.parse(JSON.stringify(envelope)));
  });

  it('returns the reason when isolation is unavailable', async () => {
    const tools = createAgentTaskTools({
      service: {
        spawn: vi.fn(async () => {
          throw new AgentTaskError('agent-task-isolation-unavailable', '项目文件夹不是 Git 仓库');
        }),
        requestCancel: vi.fn(),
      },
      observer: { status: vi.fn(), wait: vi.fn() },
    });
    const [spawn] = await run(tools, [
      ['p', 'agent_spawn', { title: 'T', prompt: 'P', access: 'workspace', isolation: 'worktree' }],
    ]);
    expect(spawn!.body).toEqual({
      error: { code: 'agent-task-isolation-unavailable', message: '项目文件夹不是 Git 仓库' },
    });
  });

  it('tells the model when to choose a worktree', () => {
    const { spawn } = createAgentTaskTools({
      service: { spawn: vi.fn(), requestCancel: vi.fn() },
      observer: { status: vi.fn(), wait: vi.fn() },
    });
    expect(spawn.description).toContain('isolation "worktree"');
    expect(spawn.description).toContain('uncommitted changes');
    expect(JSON.stringify(spawn.parameters)).toContain('worktree');
  });
});
