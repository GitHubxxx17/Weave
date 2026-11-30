import { newSessionEventSchema, type NewSessionEvent, type SessionEvent } from './events.js';
import { z } from 'zod';
import type { SessionExecutionHistoryReader } from './execution-history.js';
import type { SessionSearchIndex } from './search-index.js';

/**
 * Stable error categories exposed by Session Event Store implementations.
 */
export type SessionStoreErrorCode =
  | 'session-store-closed'
  | 'session-store-invalid-input'
  | 'session-store-io'
  | 'session-store-protocol'
  | 'session-store-migration';

/**
 * Error raised when a Store cannot satisfy an operation.
 */
export class SessionStoreError extends Error {
  readonly code: SessionStoreErrorCode;

  constructor(code: SessionStoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SessionStoreError';
    this.code = code;
  }
}

/**
 * Runtime validation for the Session identifier accepted by Store methods.
 */
export const sessionIdSchema = z.string().min(1);

/**
 * Runtime validation for incremental event reads.
 */
export const readSessionEventsOptionsSchema = z
  .object({
    afterSequence: z.number().int().nonnegative().safe().optional(),
  })
  .passthrough();

/**
 * An event of a forked Session's first batch. `occurredAt` carries the time the
 * copied fact originally happened; an event without it (the new Session's own
 * `session.created`) is stamped with the import time.
 */
export type ForkedSessionEvent = NewSessionEvent & { readonly occurredAt?: string };

/** A validated import batch: the event and the timestamp the Store writes for it. */
export interface PreparedForkedEvent {
  readonly event: NewSessionEvent;
  readonly occurredAt: string;
}

const forkImportInvalid = 'Session Event Store fork import is invalid';
const forkImportTargetNotEmpty = 'Forked events can only be imported into a Session without events';

/** Error for importing forked events into a Session that already has events. */
export function forkImportTargetError(): SessionStoreError {
  return new SessionStoreError('session-store-invalid-input', forkImportTargetNotEmpty);
}

/**
 * Validates an import batch for `importForkedEvents`. Every event must be a valid
 * new event; supplied times must be ISO instants, not later than `now`, and must
 * not decrease from one event to the next. Events without a time get `now`.
 */
export function prepareForkedEvents(
  eventsInput: readonly ForkedSessionEvent[],
  now: Date,
): readonly PreparedForkedEvent[] {
  if (!Array.isArray(eventsInput) || eventsInput.length === 0) {
    throw new SessionStoreError('session-store-invalid-input', forkImportInvalid);
  }
  const nowIso = now.toISOString();
  let previous = 0;
  return eventsInput.map((input) => {
    const parsed = newSessionEventSchema.safeParse({ type: input.type, payload: input.payload });
    if (!parsed.success) {
      throw new SessionStoreError('session-store-invalid-input', forkImportInvalid);
    }
    let occurredAt = nowIso;
    if (input.occurredAt !== undefined) {
      const stamp = z.iso.datetime().safeParse(input.occurredAt);
      const time = stamp.success ? Date.parse(stamp.data) : Number.NaN;
      if (!stamp.success || Number.isNaN(time) || time > now.getTime() || time < previous) {
        throw new SessionStoreError('session-store-invalid-input', forkImportInvalid);
      }
      previous = time;
      occurredAt = new Date(time).toISOString();
    }
    return { event: parsed.data, occurredAt };
  });
}

/**
 * Persistence boundary for append-only Session facts.
 */
export interface SessionEventStore {
  /**
   * Appends caller-provided facts and assigns Store-owned persistence fields.
   */
  append(sessionId: string, events: readonly NewSessionEvent[]): Promise<readonly SessionEvent[]>;

  /**
   * Writes the first batch of a forked Session, keeping the original times of the
   * copied facts. Only for "edit and fork": the Session must have no events yet,
   * times must be valid, not in the future and not decreasing. Optional like
   * `executionHistory`; the restricted Store a plugin gets does not offer it.
   */
  importForkedEvents?(
    sessionId: string,
    events: readonly ForkedSessionEvent[],
  ): Promise<readonly SessionEvent[]>;

  /**
   * Reads events in sequence order, optionally after a known sequence.
   */
  read(
    sessionId: string,
    options?: {
      readonly afterSequence?: number;
    },
  ): Promise<readonly SessionEvent[]>;

  /**
   * Bounded cross-session execution metadata. Optional so wrappers and test
   * doubles that do not index executions stay valid; wrappers forward it.
   */
  readonly executionHistory?: SessionExecutionHistoryReader;

  /** Derived full-text index over message text and titles; optional like `executionHistory`. */
  readonly searchIndex?: SessionSearchIndex;

  /**
   * Releases resources. Repeated calls must be safe.
   */
  close(): Promise<void>;
}
