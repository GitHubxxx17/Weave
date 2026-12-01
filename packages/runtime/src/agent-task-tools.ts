import {
  agentTaskCancelInputSchema,
  agentTaskSpawnInputSchema,
  agentTaskStatusInputSchema,
  agentTaskWaitInputSchema,
  type AgentTaskCancelInput,
  type AgentTaskSpawnInput,
  type AgentTaskStatusInput,
  type AgentTaskWaitInput,
} from '@weave/protocol';
import { agentTaskFactDigest } from '@weave/session';
import { z } from 'zod';
import type { AgentTaskObserver } from './agent-task-observer.js';
import type { AgentTaskEnvelope } from './agent-task-result.js';
import { AgentTaskError, type AgentTaskService } from './agent-task-service.js';
import {
  readAgentToolAuthority,
  type AgentToolInvocationAuthority,
} from './agent-tool-authority.js';
import type { ToolDefinition, ToolExecutionContext } from './tool-types.js';

/** Changes a worktree task left behind, listed for the parent Agent after the task settles. */
export interface AgentTaskWorktreeSummary {
  readonly taskId: string;
  readonly branch: string;
  readonly files: readonly { readonly path: string; readonly status: string }[];
  readonly filesTruncated: boolean;
  readonly diffStat: string;
}

export interface AgentTaskWorktreeReporter {
  summarize(rootSessionId: string, taskId: string): Promise<AgentTaskWorktreeSummary | undefined>;
}

export interface AgentTaskSpawnRefusal {
  readonly error: {
    readonly code: 'agent-task-isolation-unavailable' | 'agent-task-agent-unavailable';
    readonly message: string;
  };
}

export type AgentTaskToolResult = AgentTaskEnvelope & {
  readonly worktrees?: readonly AgentTaskWorktreeSummary[];
};

interface AgentTaskToolsOptions {
  readonly service: Pick<AgentTaskService, 'spawn' | 'requestCancel'>;
  readonly observer: Pick<AgentTaskObserver, 'status' | 'wait'>;
  readonly worktrees?: AgentTaskWorktreeReporter | undefined;
}

const settledStatuses: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

export interface AgentTaskTools {
  readonly spawn: ToolDefinition<AgentTaskSpawnInput, AgentTaskToolResult | AgentTaskSpawnRefusal>;
  readonly status: ToolDefinition<AgentTaskStatusInput, AgentTaskToolResult>;
  readonly wait: ToolDefinition<AgentTaskWaitInput, AgentTaskToolResult>;
  readonly cancel: ToolDefinition<AgentTaskCancelInput, AgentTaskToolResult>;
}

function requireInvocation(
  context: ToolExecutionContext,
  name: string,
): AgentToolInvocationAuthority {
  try {
    const invocation = readAgentToolAuthority(context);
    if (invocation.toolName === name) return invocation;
  } catch {
    // Only a live Pipeline invocation grants access to its root task tree.
  }
  throw new AgentTaskError(
    'agent-task-not-permitted',
    'Agent task tool requires a running root invocation',
  );
}

export function createAgentTaskTools({
  service,
  observer,
  worktrees,
}: AgentTaskToolsOptions): AgentTaskTools {
  /** Adds the changes of settled worktree tasks; a failed lookup only omits them. */
  async function withWorktrees(
    rootSessionId: string,
    envelope: AgentTaskEnvelope,
  ): Promise<AgentTaskToolResult> {
    if (worktrees === undefined) return envelope;
    const summaries: AgentTaskWorktreeSummary[] = [];
    for (const task of envelope.tasks) {
      if (task.isolation !== 'worktree' || !settledStatuses.has(task.status)) continue;
      if (summaries.length >= 4) break;
      try {
        const summary = await worktrees.summarize(rootSessionId, task.taskId);
        if (summary !== undefined) summaries.push(summary);
      } catch {
        // The task result stays usable without the change list.
      }
    }
    return summaries.length === 0 ? envelope : { ...envelope, worktrees: summaries };
  }
  return {
    spawn: {
      name: 'agent_spawn',
      description:
        'Start a one-shot child agent with its own session. Give it a self-contained prompt. Read-only is the default. Request workspace access explicitly when the child needs to edit the shared Project folder. Existing approval rules still apply to child tools. When you start several children that edit files at the same time, set access "workspace" and isolation "worktree" so each works in its own Git worktree on a new branch weave/task-<id>; the Project folder must be a Git repository with at least one commit. A worktree starts from the current HEAD, so uncommitted changes in the Project folder are not copied into it. The child\'s edits stay uncommitted in the worktree, and its result lists the changed files and a diff --stat. The default isolation "shared" edits the Project folder directly. Set agent to a custom Agent id from the Agent list to run the child as that Agent; its tools are the parent\'s current tools limited to that Agent\'s whitelist, and omitting it runs the default Agent. Use it when the work splits into two or more independent parts that can run at the same time, when one investigation would fill your context and you only need its conclusion, or when you need an independent review; do the work yourself when it is one small task, has steps that must run in order, or needs only a file or two. At most 4 children run at the same time; further children are accepted with status "queued" (queuePosition is their place in line) and start in order as running ones finish. A queued child is not rejected, and agent_wait waits for it as usual.',
      parameters: z.toJSONSchema(agentTaskSpawnInputSchema, { io: 'input' }),
      inputSchema: agentTaskSpawnInputSchema,
      readOnly: false,
      async execute(input, context) {
        const { identity } = requireInvocation(context, 'agent_spawn');
        try {
          const { taskId } = await service.spawn(input, context);
          return observer.status(identity.sessionId, { taskIds: [taskId] });
        } catch (error: unknown) {
          // The pipeline hides thrown messages, so the model gets the reason as a result.
          if (
            error instanceof AgentTaskError &&
            (error.code === 'agent-task-isolation-unavailable' ||
              error.code === 'agent-task-agent-unavailable')
          )
            return { error: { code: error.code, message: error.message } };
          throw error;
        }
      },
    },
    status: {
      name: 'agent_status',
      description:
        'Read child task status, approvals, and available result previews. Pass up to four task IDs for detail, or omit IDs to paginate tasks. A detail cursor can be used with agent_wait for the same task IDs.',
      parameters: z.toJSONSchema(agentTaskStatusInputSchema, { io: 'input' }),
      inputSchema: agentTaskStatusInputSchema,
      readOnly: true,
      async execute(input, context) {
        const { identity } = requireInvocation(context, 'agent_status');
        return withWorktrees(identity.sessionId, observer.status(identity.sessionId, input));
      },
    },
    wait: {
      name: 'agent_wait',
      description:
        'Wait for up to four child tasks to settle or need a new approval. The default wait is 30 seconds, and timeoutMs 0 reads the current snapshot. A timeout leaves tasks running. Reuse after only for the same task IDs. When allSettled is true, do not wait again for this group.',
      parameters: z.toJSONSchema(agentTaskWaitInputSchema, { io: 'input' }),
      inputSchema: agentTaskWaitInputSchema,
      readOnly: true,
      async execute(input, context) {
        const { identity } = requireInvocation(context, 'agent_wait');
        return withWorktrees(
          identity.sessionId,
          await observer.wait(identity.sessionId, input, context.signal),
        );
      },
    },
    cancel: {
      name: 'agent_cancel',
      description:
        'Request cancellation for up to four child tasks. Returns their current state while cleanup continues. Use agent_status or agent_wait to observe settlement.',
      parameters: z.toJSONSchema(agentTaskCancelInputSchema, { io: 'input' }),
      inputSchema: agentTaskCancelInputSchema,
      readOnly: false,
      async execute(input, context) {
        const { identity, toolCallId } = requireInvocation(context, 'agent_cancel');
        const operationId = agentTaskFactDigest({
          parentSessionId: identity.sessionId,
          parentTurnId: identity.turnId,
          toolCallId,
        });
        await service.requestCancel(
          identity.sessionId,
          input.taskIds,
          operationId,
          'task-cancelled',
        );
        return observer.status(identity.sessionId, { taskIds: input.taskIds });
      },
    },
  };
}
