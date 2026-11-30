import { z } from 'zod';
import type { SessionEvent } from './events.js';

/** Characters of the first user text kept per accepted execution. */
export const executionPreviewLimit = 400;

/** Upper bound for one `listExecutionAcceptances` page. */
export const maxExecutionAcceptancePage = 500;

/** Position in the newest-first acceptance order. */
export interface ExecutionAcceptanceCursor {
  readonly occurredAt: string;
  readonly eventId: string;
}

/** Closed validation for a cursor supplied by a caller. */
export const executionAcceptanceCursorSchema = z
  .object({
    occurredAt: z.iso.datetime(),
    eventId: z.string().min(1).max(240),
  })
  .strict();

/** The metadata of one `execution.accepted` event, without its input payload. */
export interface ExecutionAcceptance extends ExecutionAcceptanceCursor {
  readonly sessionId: string;
  readonly sequence: number;
  readonly executionId: string;
  readonly turnId: string;
  readonly userMessageId: string;
  readonly dispatch?: 'queued';
  /** The copy a forked Session made of an execution its source started. */
  readonly forkCopy?: true;
  readonly provider: string;
  readonly model: string;
  /** Text parts of the accepted user message, joined and bounded; never image data. */
  readonly preview: string;
}

/** Query for newest-first acceptance metadata across every session. */
export interface ExecutionAcceptanceQuery {
  /** Resume strictly after this position (older than it). */
  readonly before?: ExecutionAcceptanceCursor;
  /** Only acceptances at or after this ISO time. */
  readonly since?: string;
  readonly limit: number;
}

/** The terminal fact of one execution. */
export interface ExecutionFinishedFact {
  readonly executionId: string;
  readonly status: 'completed' | 'failed' | 'cancelled' | 'interrupted';
  readonly reason?: string;
  readonly sequence: number;
  readonly occurredAt: string;
}

/** Claim and terminal facts of one session's executions. */
export interface ExecutionLifecycleFacts {
  readonly claimed: readonly string[];
  readonly finished: readonly ExecutionFinishedFact[];
}

/**
 * Bounded, read-only access to execution facts across sessions.
 *
 * It exposes metadata only. Implementations must not scan or return full event
 * payloads, which can hold large image data.
 */
export interface SessionExecutionHistoryReader {
  listExecutionAcceptances(
    query: ExecutionAcceptanceQuery,
  ): Promise<readonly ExecutionAcceptance[]>;
  readExecutionLifecycle(
    sessionId: string,
    afterSequence?: number,
  ): Promise<ExecutionLifecycleFacts>;
}

/** Bounds a string to `limit` code points. */
export function boundCodePoints(value: string, limit: number): string {
  let result = '';
  let count = 0;
  for (const point of value) {
    if (count++ === limit) break;
    result += point;
  }
  return result;
}

/** True when `candidate` is older than `cursor` in `(occurredAt, eventId)` order. */
export function isBeforeCursor(
  candidate: ExecutionAcceptanceCursor,
  cursor: ExecutionAcceptanceCursor,
): boolean {
  return (
    candidate.occurredAt < cursor.occurredAt ||
    (candidate.occurredAt === cursor.occurredAt && candidate.eventId < cursor.eventId)
  );
}

/** Derives acceptance metadata from an in-memory event (used by the memory Store). */
export function acceptanceFromEvent(event: SessionEvent): ExecutionAcceptance | undefined {
  if (event.type !== 'execution.accepted') return undefined;
  const { payload } = event;
  const text = payload.input.userMessage.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
  return {
    sessionId: event.sessionId,
    sequence: event.sequence,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
    executionId: payload.executionId,
    turnId: payload.turnId,
    userMessageId: payload.userMessageId,
    ...(payload.dispatch === undefined ? {} : { dispatch: payload.dispatch }),
    ...(payload.forkCopy === true ? { forkCopy: true as const } : {}),
    provider: payload.input.provider,
    model: payload.input.model,
    preview: boundCodePoints(text, executionPreviewLimit),
  };
}

/** Derives lifecycle facts from in-memory events (used by the memory Store). */
export function lifecycleFromEvents(
  events: readonly SessionEvent[],
  afterSequence: number,
): ExecutionLifecycleFacts {
  const claimed: string[] = [];
  const finished: ExecutionFinishedFact[] = [];
  for (const event of events) {
    if (event.sequence <= afterSequence) continue;
    if (event.type === 'execution.claimed') claimed.push(event.payload.executionId);
    else if (event.type === 'execution.finished') {
      finished.push({
        executionId: event.payload.executionId,
        status: event.payload.status,
        ...(event.payload.reason === undefined ? {} : { reason: event.payload.reason }),
        sequence: event.sequence,
        occurredAt: event.occurredAt,
      });
    }
  }
  return { claimed, finished };
}
