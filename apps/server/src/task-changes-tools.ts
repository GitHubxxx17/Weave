import { taskIdSchema } from '@weave/protocol';
import type { NewSessionEvent, SessionEventStore } from '@weave/session';
import {
  isSensitiveWritePath,
  readAgentToolAuthority,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@weave/runtime';
import { z } from 'zod';
import { TaskChangesError, type TaskChangesService } from './task-changes.js';

const inputSchema = z.strictObject({ taskId: taskIdSchema });
type Input = z.infer<typeof inputSchema>;

export type TaskChangesToolResult =
  | {
      readonly status: 'applied';
      readonly branch: string;
      readonly files: readonly { readonly path: string; readonly status: string }[];
      readonly filesTruncated: boolean;
    }
  | { readonly status: 'discarded'; readonly taskId: string }
  | {
      readonly status: 'conflict';
      readonly message: string;
      readonly conflicts: readonly string[];
    }
  | { readonly status: 'error'; readonly code: string; readonly message: string };

export interface TaskChangesTools {
  readonly apply: ToolDefinition<Input, TaskChangesToolResult>;
  readonly discard: ToolDefinition<Input, TaskChangesToolResult>;
}

/** Only a live root invocation of the named tool may reach a task's worktree. */
function rootInvocation(context: ToolExecutionContext, name: string) {
  try {
    const invocation = readAgentToolAuthority(context);
    if (invocation.toolName === name) return invocation;
  } catch {
    // Falls through to the refusal below.
  }
  throw new Error('Task changes tools require a running root invocation');
}

/** Before `execute` there is no invocation authority yet; the service checks ownership. */
function requireSession(context: ToolExecutionContext): string {
  if (context.sessionId === undefined) throw new Error('Task changes tools require a Session');
  return context.sessionId;
}

function failure(error: unknown): TaskChangesToolResult {
  if (error instanceof TaskChangesError) {
    if (error.code === 'task-changes-conflict')
      return { status: 'conflict', message: error.message, conflicts: error.conflicts };
    return { status: 'error', code: error.code, message: error.message };
  }
  throw error;
}

export function createTaskChangesTools(options: {
  readonly service: TaskChangesService;
  readonly sessionStore: Pick<SessionEventStore, 'append'>;
}): TaskChangesTools {
  const { service, sessionStore } = options;
  return {
    apply: {
      name: 'agent_apply_task_changes',
      description:
        'Apply the changes a finished worktree child task (agent_spawn with isolation "worktree") made to the Project folder, then delete that worktree and its branch. Nothing is written when any file conflicts with the Project folder; the result lists the conflicting files and the worktree is kept so you can resolve them or discard it. Added, modified and deleted files and binary files are applied. Applying asks for approval in ask mode, and also in trust mode when a changed file is sensitive (for example package.json or CI files). The changes are not committed. The task must have finished.',
      parameters: z.toJSONSchema(inputSchema, { io: 'input' }),
      inputSchema,
      readOnly: false,
      approval: {
        operation: 'task.apply_changes',
        risk: 'high',
        asksInTrust: async (input, context) => {
          try {
            const paths = await service.plannedPaths(requireSession(context), input.taskId);
            return paths.some((path) => isSensitiveWritePath(path));
          } catch {
            return true;
          }
        },
        summarize: async (input, context) => {
          try {
            const sessionId = requireSession(context);
            const changes = await service.list(sessionId, input.taskId, context.signal);
            const sensitive = (await service.plannedPaths(sessionId, input.taskId)).filter((path) =>
              isSensitiveWritePath(path),
            );
            return {
              summary: `把子任务的改动应用到项目（${changes.files.length}${changes.filesTruncated ? '+' : ''} 个文件）`,
              inputSummary: {
                taskId: input.taskId,
                branch: changes.branch,
                files: changes.files,
                filesTruncated: changes.filesTruncated,
                diffStat: changes.diffStat,
                ...(sensitive.length === 0 ? {} : { reason: 'sensitive-path' }),
              },
            };
          } catch (error) {
            return {
              summary: '把子任务的改动应用到项目',
              inputSummary: {
                taskId: input.taskId,
                unavailable: error instanceof TaskChangesError ? error.message : '无法读取改动',
              },
            };
          }
        },
      },
      async execute(input, context) {
        const { identity } = rootInvocation(context, 'agent_apply_task_changes');
        const sessionId = identity.sessionId;
        try {
          return await service.apply(sessionId, input.taskId, {
            signal: context.signal,
            ...(context.turnId === undefined || context.toolCallId === undefined
              ? {}
              : {
                  capture: {
                    turnId: context.turnId,
                    toolCallId: context.toolCallId,
                    append: async (events: readonly NewSessionEvent[]) => {
                      await sessionStore.append(sessionId, events);
                    },
                  },
                }),
          });
        } catch (error) {
          return failure(error);
        }
      },
    },
    discard: {
      name: 'agent_discard_task_changes',
      description:
        'Throw away the changes of a finished worktree child task: deletes its worktree and branch without applying anything. This cannot be undone. The task must have finished.',
      parameters: z.toJSONSchema(inputSchema, { io: 'input' }),
      inputSchema,
      readOnly: false,
      approval: {
        operation: 'task.discard_changes',
        risk: 'high',
        summarize: async (input, context) => {
          try {
            const changes = await service.list(
              requireSession(context),
              input.taskId,
              context.signal,
            );
            return {
              summary: `丢弃子任务的改动（${changes.files.length}${changes.filesTruncated ? '+' : ''} 个文件）`,
              inputSummary: {
                taskId: input.taskId,
                branch: changes.branch,
                files: changes.files,
                filesTruncated: changes.filesTruncated,
                diffStat: changes.diffStat,
              },
            };
          } catch (error) {
            return {
              summary: '丢弃子任务的改动',
              inputSummary: {
                taskId: input.taskId,
                unavailable: error instanceof TaskChangesError ? error.message : '无法读取改动',
              },
            };
          }
        },
      },
      async execute(input, context) {
        const { identity } = rootInvocation(context, 'agent_discard_task_changes');
        try {
          await service.discard(identity.sessionId, input.taskId);
          return { status: 'discarded', taskId: input.taskId };
        } catch (error) {
          return failure(error);
        }
      },
    },
  };
}
