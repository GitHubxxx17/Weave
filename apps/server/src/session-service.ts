import { createHash, randomUUID } from 'node:crypto';
import type { WithMemoryMembershipMutation } from './memory-scope.js';
import type {
  AgentPlan,
  ContextBreakdown,
  Message,
  TokenUsage,
  FileAttachmentSummary,
  TurnRequestMetadata,
} from '@weave/protocol';
import {
  createSessionProjectionCache,
  planSessionFork,
  SessionForkError,
  SessionProjectionError,
  type SessionProjectionCache,
  sumTokenUsage,
  type SessionEventStore,
  type SessionProjection,
  type SessionMessage as ProjectedSessionMessage,
} from '@weave/session';
import {
  type Project,
  type ProjectSessionRef,
  type ProjectStore,
  WorkspaceStoreError,
} from '@weave/workspace';

/** Stable errors raised by the Server Session Service. */
export type SessionServiceErrorCode =
  | 'session-not-found'
  | 'session-archived'
  | 'session-deleted'
  | 'session-projection-invalid'
  | 'session-fork-turn-not-found'
  | 'session-fork-turn-incomplete'
  | 'session-fork-history-unfinished'
  | 'session-fork-task-session'
  | 'session-fork-settings-unavailable'
  | 'session-fork-history-invalid'
  | 'session-fork-conflict';

/** Error raised when a Session lifecycle operation cannot be completed. */
export class SessionServiceError extends Error {
  readonly code: SessionServiceErrorCode;

  constructor(code: SessionServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SessionServiceError';
    this.code = code;
  }
}

/** A compact Session representation used by Project and Session list APIs. */
export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly archivedAt: string | undefined;
  readonly deletedAt: string | undefined;
  readonly lastSequence: number;
  readonly lastMessage: Message | undefined;
  /** Set on a Session created by dispatching an Agent task; absent on root Sessions. */
  readonly taskOrigin?: {
    readonly taskId: string;
    readonly rootSessionId: string;
    readonly parentSessionId: string;
  };
}

/** A Session summary with its complete projected messages. */
export interface SessionDetail extends SessionSummary {
  /** Custom Agent the user selected for this Session; absent means the default Weave Agent. */
  readonly agentId?: string;
  /** Set on a Session created by "edit and fork". */
  readonly forkedFrom?: { readonly sessionId: string; readonly turnId: string };
  readonly messages: readonly SessionMessage[];
  readonly turns: readonly SessionTurnSummary[];
  /** Model-summary compactions in event order; the last one is in effect. */
  readonly compactions: readonly SessionCompactionSummary[];
}

/** A `context.compacted` fact as Studio shows it: divider, summary text and token counts. */
export type SessionCompactionSummary = SessionProjection['compactions'][number];

/** A durable message with the metadata needed by Studio timelines. */
export type SessionMessage = ProjectedSessionMessage['message'] & {
  readonly messageId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  /** Exact Turn association, including linked user messages in new logs. */
  readonly turnId?: string;
  readonly fileAttachments?: readonly FileAttachmentSummary[];
  /** `insert`: joined an already running Turn at a step boundary. */
  readonly delivery?: 'insert';
};

/** Per-Turn timing, attribution, and token usage summed over its model steps. */
export interface SessionTurnSummary {
  readonly turnId: string;
  readonly userMessageId?: string;
  readonly request?: import('@weave/protocol').TurnRequestMetadata;
  readonly skills?: SessionProjection['turns'][number]['skills'];
  readonly status: 'running' | 'completed' | 'failed' | 'cancelled';
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly usage?: TokenUsage;
  /** Deterministic send-window composition of the Turn's last model step. */
  readonly context?: ContextBreakdown;
  /** Current task plan, from the Turn's most recent `update_plan` call. */
  readonly plan?: AgentPlan;
  readonly modelSteps: readonly {
    readonly startedAt: string;
    readonly completedAt?: string;
    readonly usage?: TokenUsage;
    readonly context?: ContextBreakdown;
  }[];
  /** Per-tool-call outcome, so clients can show accurate status after reload. */
  readonly toolResults: readonly {
    readonly toolCallId: string;
    readonly status: 'completed' | 'failed';
    readonly errorCode?: string;
    readonly errorReason?: 'agent-allowlist' | 'task-scope' | 'run-authority';
    readonly errorAgentId?: string;
    readonly errorAgentName?: string;
  }[];
  readonly toolCalls: number;
  readonly failedToolCalls: number;
}

/** A recoverable warning for one damaged Session in a Project list. */
export interface ProjectListWarning {
  readonly code: 'session-projection-invalid';
  readonly sessionId: string;
}

/** Result of listing a Project's valid Session summaries. */
export interface SessionListResult {
  readonly sessions: readonly SessionSummary[];
  readonly warnings: readonly ProjectListWarning[];
}

/** Dependencies used by the Server Session Service. */
export interface SessionServiceOptions {
  readonly projectStore: ProjectStore;
  readonly sessionStore: SessionEventStore;
  /** Shared incremental projection cache; created from `sessionStore` when omitted. */
  readonly projectionCache?: SessionProjectionCache;
  readonly withMemoryMembershipMutation?: WithMemoryMembershipMutation;
  /** Serializes lifecycle mutation with durable execution admission. */
  readonly withSessionIdle?: <T>(sessionId: string, operation: () => Promise<T>) => Promise<T>;
  /** Runs after a Session was deleted; failures are ignored because the delete already happened. */
  readonly onDeleted?: ((sessionId: string) => Promise<void>) | undefined;
}

const defaultSessionTitle = '未命名会话';

function sessionNotFound(sessionId: string): SessionServiceError {
  return new SessionServiceError('session-not-found', `Session ${sessionId} does not exist`);
}

function projectionInvalid(sessionId: string, cause?: unknown): SessionServiceError {
  return new SessionServiceError(
    'session-projection-invalid',
    `Session ${sessionId} cannot be projected`,
    cause === undefined ? undefined : { cause },
  );
}

function titleFor(projection: SessionProjection): string {
  return projection.title ?? defaultSessionTitle;
}

function lastMessageFor(projection: SessionProjection): Message | undefined {
  return projection.messages.at(-1)?.message;
}

function summaryFor(sessionId: string, projection: SessionProjection): SessionSummary {
  const origin = projection.agentTasks?.origin;
  return {
    id: sessionId,
    title: titleFor(projection),
    archivedAt: projection.archivedAt,
    deletedAt: projection.deletedAt,
    lastSequence: projection.lastSequence,
    lastMessage: lastMessageFor(projection),
    ...(origin === undefined
      ? {}
      : {
          taskOrigin: {
            taskId: origin.taskId,
            rootSessionId: origin.rootSessionId,
            parentSessionId: origin.parentSessionId,
          },
        }),
  };
}

function detailFor(sessionId: string, projection: SessionProjection): SessionDetail {
  return {
    ...summaryFor(sessionId, projection),
    ...(projection.forkedFrom === undefined ? {} : { forkedFrom: projection.forkedFrom }),
    ...(projection.agentId === undefined ? {} : { agentId: projection.agentId }),
    messages: projection.messages.map((item) => ({
      ...item.message,
      messageId: item.messageId,
      sequence: item.sequence,
      occurredAt: item.occurredAt,
      ...(item.turnId === undefined ? {} : { turnId: item.turnId }),
      ...(item.fileAttachments === undefined ? {} : { fileAttachments: item.fileAttachments }),
      ...(item.delivery === undefined ? {} : { delivery: item.delivery }),
    })),
    turns: projection.turns.map(turnSummaryFor),
    compactions: projection.compactions,
  };
}

/** Collapses one projected Turn into the numbers Studio shows per reply. */
export function turnSummaryFor(turn: SessionProjection['turns'][number]): SessionTurnSummary {
  const modelSteps = turn.steps.filter((step) => step.kind === 'model');
  const lastModelStep = modelSteps.at(-1);
  const usage = sumTokenUsage(modelSteps.map((step) => step.usage));
  // The representative context is the most recent model step that recorded one.
  const context = modelSteps.reduceRight<ContextBreakdown | undefined>(
    (found, step) => found ?? step.context,
    undefined,
  );
  // The plan rides a tool step (the `update_plan` call), not a model step, so it
  // is taken from the most recent step of any kind that recorded one.
  const plan = turn.steps.reduceRight<AgentPlan | undefined>(
    (found, step) => found ?? step.plan,
    undefined,
  );
  return {
    turnId: turn.turnId,
    ...(turn.userMessageId === undefined ? {} : { userMessageId: turn.userMessageId }),
    ...(turn.request === undefined ? {} : { request: turn.request }),
    ...(turn.skills === undefined ? {} : { skills: turn.skills }),
    status: turn.status,
    startedAt: turn.startedAt,
    ...(turn.completedAt === undefined ? {} : { completedAt: turn.completedAt }),
    ...(lastModelStep?.provider === undefined ? {} : { provider: lastModelStep.provider }),
    ...(lastModelStep?.model === undefined ? {} : { model: lastModelStep.model }),
    ...(usage === undefined ? {} : { usage }),
    ...(context === undefined ? {} : { context }),
    ...(plan === undefined ? {} : { plan }),
    modelSteps: modelSteps.map((step) => ({
      startedAt: step.startedAt,
      ...(step.completedAt === undefined ? {} : { completedAt: step.completedAt }),
      ...(step.usage === undefined ? {} : { usage: step.usage }),
      ...(step.context === undefined ? {} : { context: step.context }),
    })),
    toolResults: turn.toolResults.map((result) => ({
      toolCallId: result.toolCallId,
      status: result.status,
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
      ...(result.errorReason === undefined ? {} : { errorReason: result.errorReason }),
      ...(result.errorAgentId === undefined ? {} : { errorAgentId: result.errorAgentId }),
      ...(result.errorAgentName === undefined ? {} : { errorAgentName: result.errorAgentName }),
    })),
    toolCalls: turn.toolCalls.length,
    failedToolCalls: turn.toolResults.filter((result) => result.status === 'failed').length,
  };
}

function rethrowProjectionError(sessionId: string, error: unknown): never {
  if (error instanceof SessionProjectionError) {
    throw projectionInvalid(sessionId, error);
  }
  throw error;
}

function assertProjectExists(project: Project | undefined, projectId: string): Project {
  if (project === undefined) {
    throw new WorkspaceStoreError(
      'workspace-project-not-found',
      `Project ${projectId} does not exist`,
    );
  }
  return project;
}

/** A Session id derived from the source and the client's request id, so a retry finds its Session. */
function forkSessionId(sourceSessionId: string, requestId: string): string {
  const hex = createHash('sha256').update(`fork\0${sourceSessionId}\0${requestId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Creates the Server-owned Session lifecycle service.
 *
 * The service reads and projects durable events before appending lifecycle
 * transitions, keeping HTTP handlers free of Session state-machine logic.
 */
export function createSessionService(options: SessionServiceOptions): SessionService {
  const { projectStore, sessionStore } = options;
  const withMemoryMembershipMutation: WithMemoryMembershipMutation =
    options.withMemoryMembershipMutation ?? ((_sessionId, operation) => operation());
  const withSessionIdle =
    options.withSessionIdle ?? (<T>(_id: string, operation: () => Promise<T>) => operation());
  // One fork per derived Session id at a time; a retry waits for the first attempt.
  const forkGates = new Map<string, Promise<unknown>>();
  async function withForkGate<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = forkGates.get(key) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    const tracked = current.catch(() => undefined);
    forkGates.set(key, tracked);
    try {
      return await current;
    } finally {
      if (forkGates.get(key) === tracked) forkGates.delete(key);
    }
  }
  // Read-through incremental projection: a Session's history is parsed once and
  // later reads fold only new events, instead of replaying the whole log on
  // every get, lifecycle transition, and project-list entry.
  const projectionCache = options.projectionCache ?? createSessionProjectionCache(sessionStore);

  async function readProjection(sessionId: string): Promise<SessionProjection> {
    let projection: SessionProjection | undefined;
    try {
      projection = await projectionCache.project(sessionId);
    } catch (error) {
      return rethrowProjectionError(sessionId, error);
    }
    if (projection === undefined) {
      throw sessionNotFound(sessionId);
    }
    return projection;
  }

  async function appendLifecycleEvent(
    sessionId: string,
    projection: SessionProjection,
    event:
      | { readonly type: 'session.renamed'; readonly payload: { readonly title: string } }
      | { readonly type: 'agent.selected'; readonly payload: { readonly agentId: string } }
      | {
          readonly type: 'session.archived' | 'session.restored' | 'session.deleted';
          readonly payload: { readonly reason?: string };
        },
  ): Promise<SessionDetail> {
    await sessionStore.append(sessionId, [event]);
    return detailFor(sessionId, await readProjection(sessionId));
  }

  return {
    async create(projectId: string, title?: string): Promise<SessionDetail> {
      assertProjectExists(await projectStore.getProject(projectId), projectId);

      const sessionId = randomUUID();
      return withMemoryMembershipMutation(sessionId, async () => {
        await sessionStore.append(sessionId, [
          {
            type: 'session.created',
            payload: title === undefined ? {} : { title },
          },
        ]);

        try {
          await projectStore.attachSession(projectId, sessionId);
        } catch (error) {
          try {
            await sessionStore.append(sessionId, [
              {
                type: 'session.deleted',
                payload: { reason: 'project-session-attach-failed' },
              },
            ]);
          } catch (compensationError) {
            throw new AggregateError(
              [error, compensationError],
              'Session creation and compensation failed',
              { cause: compensationError },
            );
          }
          throw error;
        }

        return detailFor(sessionId, await readProjection(sessionId));
      });
    },

    async get(sessionId: string): Promise<SessionDetail> {
      return detailFor(sessionId, await readProjection(sessionId));
    },

    async fork<T>(
      sourceSessionId: string,
      request: SessionForkRequest,
      admit: (created: SessionForkResult) => Promise<T>,
    ): Promise<SessionForkResult & { readonly admitted: T }> {
      const source = await readProjection(sourceSessionId);
      if (source.deletedAt !== undefined) {
        throw new SessionServiceError('session-deleted', `Session ${sourceSessionId} is deleted`);
      }
      // The new Session lives in the same Project as the source.
      let projectId: string | undefined;
      for (const project of await projectStore.listProjects()) {
        const refs = await projectStore.listSessionRefs(project.id);
        if (refs.some((ref) => ref.sessionId === sourceSessionId)) {
          projectId = project.id;
          break;
        }
      }
      if (projectId === undefined) throw sessionNotFound(sourceSessionId);
      const owningProjectId = projectId;
      const newSessionId = forkSessionId(sourceSessionId, request.requestId);
      return withForkGate(newSessionId, async () => {
        const created = await createFork();
        return { ...created, admitted: await admit(created) };
      });
      async function createFork(): Promise<SessionForkResult> {
        let plan;
        try {
          plan = planSessionFork(await sessionStore.read(sourceSessionId), {
            sessionId: sourceSessionId,
            turnId: request.turnId,
            title: `${titleFor(source)}（分叉）`,
          });
        } catch (error) {
          if (error instanceof SessionForkError)
            throw new SessionServiceError(error.code, error.message, { cause: error });
          throw error;
        }
        const existing = await sessionStore.read(newSessionId);
        if (existing.length > 0) {
          // A retry of the same request: reuse the Session it already created.
          const found = await readProjection(newSessionId);
          if (
            found.forkedFrom?.sessionId !== sourceSessionId ||
            found.forkedFrom.turnId !== request.turnId
          )
            throw new SessionServiceError(
              'session-fork-conflict',
              'The request id already belongs to a different fork',
            );
          if (found.deletedAt !== undefined)
            throw new SessionServiceError('session-deleted', `Session ${newSessionId} is deleted`);
          try {
            await projectStore.attachSession(owningProjectId, newSessionId);
          } catch (error) {
            if (!(
              error instanceof WorkspaceStoreError &&
              error.code === 'workspace-session-already-attached'
            ))
              throw error;
          }
          return {
            detail: detailFor(newSessionId, found),
            projectId: owningProjectId,
            request: plan.request,
          };
        }
        return withMemoryMembershipMutation(newSessionId, async () => {
          // Copied facts keep their original times; only `session.created` starts now.
          if (sessionStore.importForkedEvents === undefined) {
            throw new SessionServiceError(
              'session-fork-history-invalid',
              'The Session Store cannot import a forked history',
            );
          }
          await sessionStore.importForkedEvents(newSessionId, plan.events);
          try {
            await projectStore.attachSession(owningProjectId, newSessionId);
          } catch (error) {
            try {
              await sessionStore.append(newSessionId, [
                { type: 'session.deleted', payload: { reason: 'project-session-attach-failed' } },
              ]);
            } catch (compensationError) {
              throw new AggregateError(
                [error, compensationError],
                'Session fork and compensation failed',
                { cause: compensationError },
              );
            }
            throw error;
          }
          return {
            detail: detailFor(newSessionId, await readProjection(newSessionId)),
            projectId: owningProjectId,
            request: plan.request,
          };
        });
      }
    },

    async listProjectSessions(
      projectId: string,
      listOptions?: { readonly includeArchived?: boolean },
    ): Promise<SessionListResult> {
      assertProjectExists(await projectStore.getProject(projectId), projectId);
      const refs: readonly ProjectSessionRef[] = await projectStore.listSessionRefs(projectId);
      const sessions: SessionSummary[] = [];
      const warnings: ProjectListWarning[] = [];
      const includeArchived = listOptions?.includeArchived ?? false;

      for (const ref of refs) {
        try {
          const projection = await readProjection(ref.sessionId);
          if (projection.deletedAt !== undefined) {
            continue;
          }
          if (!includeArchived && projection.archivedAt !== undefined) {
            continue;
          }
          sessions.push(summaryFor(ref.sessionId, projection));
        } catch (error) {
          if (error instanceof SessionServiceError && error.code === 'session-not-found') {
            warnings.push({ code: 'session-projection-invalid', sessionId: ref.sessionId });
            continue;
          }
          if (error instanceof SessionServiceError && error.code === 'session-projection-invalid') {
            warnings.push({ code: 'session-projection-invalid', sessionId: ref.sessionId });
            continue;
          }
          throw error;
        }
      }

      return { sessions, warnings };
    },

    async rename(sessionId: string, title: string): Promise<SessionDetail> {
      const projection = await readProjection(sessionId);
      if (projection.deletedAt !== undefined) {
        throw new SessionServiceError('session-deleted', `Session ${sessionId} is deleted`);
      }
      return appendLifecycleEvent(sessionId, projection, {
        type: 'session.renamed',
        payload: { title },
      });
    },

    async selectAgent(sessionId: string, agentId: string): Promise<SessionDetail> {
      // A switch while a Turn runs is fine: it only changes what the next execution is asked to use.
      const projection = await readProjection(sessionId);
      if (projection.deletedAt !== undefined) {
        throw new SessionServiceError('session-deleted', `Session ${sessionId} is deleted`);
      }
      if (projection.archivedAt !== undefined) {
        throw new SessionServiceError('session-archived', `Session ${sessionId} is archived`);
      }
      if ((projection.agentId ?? 'weave') === agentId) return detailFor(sessionId, projection);
      return appendLifecycleEvent(sessionId, projection, {
        type: 'agent.selected',
        payload: { agentId },
      });
    },

    async archive(sessionId: string): Promise<SessionDetail> {
      return withSessionIdle(sessionId, async () => {
        const projection = await readProjection(sessionId);
        if (projection.deletedAt !== undefined) {
          throw new SessionServiceError('session-deleted', `Session ${sessionId} is deleted`);
        }
        if (projection.archivedAt !== undefined) {
          return detailFor(sessionId, projection);
        }
        return appendLifecycleEvent(sessionId, projection, {
          type: 'session.archived',
          payload: {},
        });
      });
    },

    async restore(sessionId: string): Promise<SessionDetail> {
      const projection = await readProjection(sessionId);
      if (projection.deletedAt !== undefined) {
        throw new SessionServiceError('session-deleted', `Session ${sessionId} is deleted`);
      }
      if (projection.archivedAt === undefined) {
        return detailFor(sessionId, projection);
      }
      return appendLifecycleEvent(sessionId, projection, {
        type: 'session.restored',
        payload: {},
      });
    },

    async delete(sessionId: string): Promise<SessionDetail> {
      let deletedNow = false;
      const detail = await withSessionIdle(sessionId, async () => {
        const projection = await readProjection(sessionId);
        if (projection.deletedAt !== undefined) {
          return detailFor(sessionId, projection);
        }
        const deleted = await withMemoryMembershipMutation(sessionId, () =>
          appendLifecycleEvent(sessionId, projection, {
            type: 'session.deleted',
            payload: {},
          }),
        );
        deletedNow = true;
        return deleted;
      });
      if (deletedNow) await options.onDeleted?.(sessionId).catch(() => undefined);
      return detail;
    },

    async assertRunnable(sessionId: string): Promise<void> {
      const projection = await readProjection(sessionId);
      if (projection.deletedAt !== undefined) {
        throw new SessionServiceError('session-deleted', `Session ${sessionId} is deleted`);
      }
      if (projection.archivedAt !== undefined) {
        throw new SessionServiceError('session-archived', `Session ${sessionId} is archived`);
      }
    },

    async close(): Promise<void> {
      await projectStore.close();
      await sessionStore.close();
    },
  };
}

/** Edit a past user message and continue from there in a new Session. */
export interface SessionForkRequest {
  readonly turnId: string;
  /** Client request id; the same id returns the same new Session. */
  readonly requestId: string;
}

export interface SessionForkResult {
  readonly detail: SessionDetail;
  readonly projectId: string;
  /** Model, effort and permission mode of the forked Turn. */
  readonly request: TurnRequestMetadata;
}

export interface SessionService {
  create(projectId: string, title?: string): Promise<SessionDetail>;
  /**
   * Copies the history before `request.turnId` into a new Session of the same
   * Project, then runs `admit` (the first execution) inside the same gate.
   */
  fork<T>(
    sourceSessionId: string,
    request: SessionForkRequest,
    admit: (created: SessionForkResult) => Promise<T>,
  ): Promise<SessionForkResult & { readonly admitted: T }>;
  get(sessionId: string): Promise<SessionDetail>;
  listProjectSessions(
    projectId: string,
    options?: { readonly includeArchived?: boolean },
  ): Promise<SessionListResult>;
  rename(sessionId: string, title: string): Promise<SessionDetail>;
  /** Records the Agent used for this Session's next executions (`weave` is the default Agent). */
  selectAgent(sessionId: string, agentId: string): Promise<SessionDetail>;
  archive(sessionId: string): Promise<SessionDetail>;
  restore(sessionId: string): Promise<SessionDetail>;
  delete(sessionId: string): Promise<SessionDetail>;
  assertRunnable(sessionId: string): Promise<void>;
  close(): Promise<void>;
}

export type { Project };
