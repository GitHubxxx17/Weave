import {
  boundCodePoints,
  type ExecutionAcceptance,
  type ExecutionAcceptanceCursor,
  type ExecutionLifecycleFacts,
  type SessionEventStore,
  type SessionExecutionHistoryReader,
  type SessionProjection,
  type SessionProjectionCache,
  SessionProjectionError,
} from '@weave/session';
import { WorkspaceStoreError, type ProjectStore } from '@weave/workspace';
import { turnSummaryFor } from './session-service.js';

/** Statuses a history row can show. */
export const executionHistoryStatuses = [
  'completed',
  'failed',
  'stopped',
  'step-limit',
  'running',
  'queued',
] as const;
export type ExecutionHistoryStatus = (typeof executionHistoryStatuses)[number];

export const defaultHistoryLimit = 50;
export const maxHistoryLimit = 100;
/** Acceptance rows read from SQLite per batch. */
const scanBatchSize = 100;
/** Acceptance rows examined per request, whatever the filters match. */
export const maxHistoryScan = 1000;
const previewLength = 80;

/** Summary fields shared by top-level and sub-task rows. */
export interface ExecutionHistoryEntry {
  readonly executionId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly userMessageId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly sessionTitle: string;
  readonly sessionArchived: boolean;
  readonly createdAt: string;
  readonly preview: string;
  readonly status: ExecutionHistoryStatus;
  readonly durationMs?: number;
  readonly provider?: string;
  readonly model?: string;
  /** Custom Agent of the run; absent for the default Weave Agent. */
  readonly agentId?: string;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly totalTokens?: number;
  };
  readonly toolCalls: number;
  readonly failedToolCalls: number;
}

export interface ExecutionHistoryChild extends ExecutionHistoryEntry {
  readonly taskId: string;
  readonly title: string;
}

export interface ExecutionHistoryItem extends ExecutionHistoryEntry {
  readonly children: readonly ExecutionHistoryChild[];
}

export interface ExecutionHistoryPage {
  readonly items: readonly ExecutionHistoryItem[];
  readonly nextCursor?: string;
}

export interface ExecutionHistoryQuery {
  readonly cursor?: ExecutionAcceptanceCursor;
  readonly limit?: number;
  readonly projectId?: string;
  readonly status?: ExecutionHistoryStatus;
  readonly since?: string;
}

export interface ExecutionHistoryService {
  list(query: ExecutionHistoryQuery): Promise<ExecutionHistoryPage>;
}

export type ExecutionHistoryErrorCode = 'execution-history-unavailable';

export class ExecutionHistoryError extends Error {
  readonly code: ExecutionHistoryErrorCode;

  constructor(code: ExecutionHistoryErrorCode, message: string) {
    super(message);
    this.name = 'ExecutionHistoryError';
    this.code = code;
  }
}

export interface ExecutionHistoryOptions {
  readonly projectStore: ProjectStore;
  readonly sessionStore: SessionEventStore;
  readonly projectionCache: SessionProjectionCache;
}

/** Encodes an acceptance position as an opaque URL-safe cursor. */
export function encodeHistoryCursor(cursor: ExecutionAcceptanceCursor): string {
  return Buffer.from(JSON.stringify([cursor.occurredAt, cursor.eventId]), 'utf8').toString(
    'base64url',
  );
}

/** Decodes a cursor; returns `undefined` for anything this service did not produce. */
export function decodeHistoryCursor(value: string): ExecutionAcceptanceCursor | undefined {
  if (!/^[A-Za-z0-9_-]{1,600}$/.test(value)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string' &&
      Number.isFinite(Date.parse(parsed[0])) &&
      parsed[1].length > 0 &&
      parsed[1].length <= 240
    ) {
      return { occurredAt: parsed[0], eventId: parsed[1] };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function statusFor(
  executionId: string,
  queuedDispatch: boolean,
  turnReason: string | undefined,
  facts: ExecutionLifecycleFacts,
): ExecutionHistoryStatus {
  const finished = facts.finished.find((fact) => fact.executionId === executionId);
  if (finished !== undefined) {
    if (finished.status === 'completed') {
      return finished.reason === 'agent-step-limit' || turnReason === 'agent-step-limit'
        ? 'step-limit'
        : 'completed';
    }
    return finished.status === 'failed' ? 'failed' : 'stopped';
  }
  return queuedDispatch && !facts.claimed.includes(executionId) ? 'queued' : 'running';
}

function elapsed(startedAt: string, completedAt: string | undefined): number | undefined {
  if (completedAt === undefined) return undefined;
  const value = Date.parse(completedAt) - Date.parse(startedAt);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Builds the cross-session execution timeline.
 *
 * Reads are bounded: acceptance metadata comes newest-first from the indexed
 * Store reader in small batches, each batch row costs one cached projection and
 * one indexed lifecycle query, and a request examines at most `maxHistoryScan`
 * acceptances however selective the filters are.
 */
export function createExecutionHistoryService(
  options: ExecutionHistoryOptions,
): ExecutionHistoryService {
  const reader: SessionExecutionHistoryReader | undefined = options.sessionStore.executionHistory;

  return {
    async list(query) {
      if (reader === undefined) {
        throw new ExecutionHistoryError(
          'execution-history-unavailable',
          'The Session Store does not provide execution history',
        );
      }
      const limit = Math.min(query.limit ?? defaultHistoryLimit, maxHistoryLimit);
      const projects = await options.projectStore.listProjects();
      if (query.projectId !== undefined && !projects.some(({ id }) => id === query.projectId)) {
        throw new WorkspaceStoreError(
          'workspace-project-not-found',
          `Project ${query.projectId} does not exist`,
        );
      }
      const projectOfSession = new Map<string, { id: string; name: string }>();
      for (const project of projects) {
        if (query.projectId !== undefined && project.id !== query.projectId) continue;
        for (const ref of await options.projectStore.listSessionRefs(project.id)) {
          projectOfSession.set(ref.sessionId, { id: project.id, name: project.name });
        }
      }

      // One request reads each session's projection and lifecycle at most once.
      const projections = new Map<string, Promise<SessionProjection | undefined>>();
      const lifecycles = new Map<string, Promise<ExecutionLifecycleFacts>>();
      const projectionOf = (sessionId: string): Promise<SessionProjection | undefined> => {
        let value = projections.get(sessionId);
        if (value === undefined) {
          value = options.projectionCache.project(sessionId).catch((error: unknown) => {
            if (error instanceof SessionProjectionError) return undefined;
            throw error;
          });
          projections.set(sessionId, value);
        }
        return value;
      };
      const lifecycleOf = (sessionId: string): Promise<ExecutionLifecycleFacts> => {
        let value = lifecycles.get(sessionId);
        if (value === undefined) {
          value = reader.readExecutionLifecycle(sessionId);
          lifecycles.set(sessionId, value);
        }
        return value;
      };

      /**
       * A forked Session copies the executions that came before the edited message. The copy
       * is marked when it is made; a fork made before the mark existed is recognized by its
       * Turn also being in the source Session, which the fork shows under its own name.
       */
      async function isForkCopy(row: ExecutionAcceptance, session: SessionProjection) {
        if (row.forkCopy === true) return true;
        if (session.forkedFrom === undefined) return false;
        const source = await projectionOf(session.forkedFrom.sessionId);
        return (
          source !== undefined &&
          source.deletedAt === undefined &&
          source.turns.some((entry) => entry.turnId === row.turnId)
        );
      }

      async function childrenOf(
        parent: SessionProjection,
        parentTurnId: string,
        project: { id: string; name: string },
      ): Promise<readonly ExecutionHistoryChild[]> {
        const children: ExecutionHistoryChild[] = [];
        for (const task of parent.agentTasks?.tasks ?? []) {
          if (task.parentTurnId !== parentTurnId) continue;
          const child = await projectionOf(task.childSessionId);
          if (child === undefined || child.deletedAt !== undefined) continue;
          const turn = child.turns.find((entry) => entry.turnId === task.childTurnId);
          const facts = await lifecycleOf(task.childSessionId);
          const hasExecution =
            facts.finished.some((fact) => fact.executionId === task.childExecutionId) ||
            turn !== undefined ||
            task.dispatched !== undefined;
          const status: ExecutionHistoryStatus = hasExecution
            ? statusFor(task.childExecutionId, turn === undefined, turn?.reason, facts)
            : task.settled === undefined
              ? 'queued'
              : 'failed';
          const summary = turn === undefined ? undefined : turnSummaryFor(turn);
          children.push({
            ...entryFields({
              executionId: task.childExecutionId,
              sessionId: task.childSessionId,
              turnId: task.childTurnId,
              userMessageId: task.childUserMessageId,
              project,
              session: child,
              createdAt: task.acceptedAt,
              preview: task.title,
              status,
              turn: summary,
              provider: undefined,
              model: undefined,
            }),
            taskId: task.taskId,
            title: task.title,
          });
        }
        return children;
      }

      const items: ExecutionHistoryItem[] = [];
      let position: ExecutionAcceptanceCursor | undefined = query.cursor;
      let scanned = 0;
      let nextCursor: ExecutionAcceptanceCursor | undefined;
      scan: while (scanned < maxHistoryScan) {
        const batch: readonly ExecutionAcceptance[] = await reader.listExecutionAcceptances({
          ...(position === undefined ? {} : { before: position }),
          ...(query.since === undefined ? {} : { since: query.since }),
          limit: scanBatchSize,
        });
        for (const row of batch) {
          scanned += 1;
          position = { occurredAt: row.occurredAt, eventId: row.eventId };
          const project = projectOfSession.get(row.sessionId);
          if (project === undefined) continue;
          const session = await projectionOf(row.sessionId);
          // Deleted sessions are hidden; child sessions are listed under their parent.
          if (
            session === undefined ||
            session.deletedAt !== undefined ||
            session.agentTasks?.origin !== undefined
          ) {
            continue;
          }
          // Only executions this Session started itself; copies stay in its conversation.
          if (await isForkCopy(row, session)) continue;
          const turn = session.turns.find((entry) => entry.turnId === row.turnId);
          const status = statusFor(
            row.executionId,
            row.dispatch === 'queued',
            turn?.reason,
            await lifecycleOf(row.sessionId),
          );
          if (query.status !== undefined && status !== query.status) continue;
          items.push({
            ...entryFields({
              executionId: row.executionId,
              sessionId: row.sessionId,
              turnId: row.turnId,
              userMessageId: row.userMessageId,
              project,
              session,
              createdAt: row.occurredAt,
              preview: row.preview,
              status,
              turn: turn === undefined ? undefined : turnSummaryFor(turn),
              provider: row.provider,
              model: row.model,
            }),
            children: await childrenOf(session, row.turnId, project),
          });
          if (items.length === limit) {
            nextCursor = position;
            break scan;
          }
        }
        if (batch.length < scanBatchSize) break;
      }
      // Scan budget used up without filling the page: let the client continue.
      if (nextCursor === undefined && scanned >= maxHistoryScan) nextCursor = position;
      return {
        items,
        ...(nextCursor === undefined ? {} : { nextCursor: encodeHistoryCursor(nextCursor) }),
      };
    },
  };
}

function entryFields(input: {
  readonly executionId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly userMessageId: string;
  readonly project: { readonly id: string; readonly name: string };
  readonly session: SessionProjection;
  readonly createdAt: string;
  readonly preview: string;
  readonly status: ExecutionHistoryStatus;
  readonly turn: ReturnType<typeof turnSummaryFor> | undefined;
  readonly provider: string | undefined;
  readonly model: string | undefined;
}): ExecutionHistoryEntry {
  const { turn } = input;
  const provider = turn?.provider ?? input.provider;
  const model = turn?.model ?? input.model;
  const durationMs = turn === undefined ? undefined : elapsed(turn.startedAt, turn.completedAt);
  const usage = turn?.usage;
  return {
    executionId: input.executionId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    userMessageId: input.userMessageId,
    projectId: input.project.id,
    projectName: input.project.name,
    sessionTitle: input.session.title ?? '未命名会话',
    sessionArchived: input.session.archivedAt !== undefined,
    createdAt: input.createdAt,
    preview: boundCodePoints(input.preview.replace(/\s+/g, ' ').trim(), previewLength),
    status: input.status,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(turn?.request?.agent === undefined ? {} : { agentId: turn.request.agent.id }),
    ...(usage === undefined
      ? {}
      : {
          usage: {
            ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
            ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
            ...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
          },
        }),
    toolCalls: turn?.toolCalls ?? 0,
    failedToolCalls: turn?.failedToolCalls ?? 0,
  };
}
