import { randomUUID } from 'node:crypto';
import {
  newSessionEventSchema,
  sessionEventSchema,
  type NewSessionEvent,
  type SessionEvent,
} from './events.js';
import {
  acceptanceFromEvent,
  isBeforeCursor,
  lifecycleFromEvents,
  maxExecutionAcceptancePage,
  type ExecutionAcceptance,
} from './execution-history.js';
import {
  readSessionEventsOptionsSchema,
  sessionIdSchema,
  SessionStoreError,
  type SessionEventStore,
} from './store.js';

const closedMessage = 'Session Event Store is closed';
const invalidInputMessage = 'Session Event Store input is invalid';

function cloneEvent(event: SessionEvent): SessionEvent {
  return structuredClone(event);
}

function requireOpen(closed: boolean): void {
  if (closed) {
    throw new SessionStoreError('session-store-closed', closedMessage);
  }
}

/**
 * Creates an isolated in-memory implementation of the append-only Store.
 */
export function createInMemorySessionEventStore(): SessionEventStore {
  const eventsBySession = new Map<string, SessionEvent[]>();
  let closed = false;

  return {
    executionHistory: {
      async listExecutionAcceptances(query) {
        requireOpen(closed);
        const limit = Math.min(Math.max(1, Math.trunc(query.limit)), maxExecutionAcceptancePage);
        const accepted: ExecutionAcceptance[] = [];
        for (const events of eventsBySession.values()) {
          for (const event of events) {
            const acceptance = acceptanceFromEvent(event);
            if (acceptance === undefined) continue;
            if (query.since !== undefined && acceptance.occurredAt < query.since) continue;
            if (query.before !== undefined && !isBeforeCursor(acceptance, query.before)) continue;
            accepted.push(acceptance);
          }
        }
        accepted.sort((a, b) => (isBeforeCursor(a, b) ? 1 : isBeforeCursor(b, a) ? -1 : 0));
        return accepted.slice(0, limit);
      },
      async readExecutionLifecycle(sessionId, afterSequence = 0) {
        requireOpen(closed);
        return lifecycleFromEvents(eventsBySession.get(sessionId) ?? [], afterSequence);
      },
    },

    async append(
      sessionIdInput: string,
      eventsInput: readonly NewSessionEvent[],
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);

      const sessionIdResult = sessionIdSchema.safeParse(sessionIdInput);
      const eventsResult = Array.isArray(eventsInput)
        ? eventsInput.map((event) => newSessionEventSchema.safeParse(event))
        : [];

      if (
        !sessionIdResult.success ||
        !Array.isArray(eventsInput) ||
        eventsResult.some((result) => !result.success)
      ) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }

      if (eventsInput.length === 0) {
        return [];
      }

      const existingEvents = eventsBySession.get(sessionIdInput) ?? [];
      const nextEvents = eventsInput.map((event, index) =>
        // Store-owned fields come last so a caller cannot override the
        // sequence, event id, or timestamp by including them in the payload.
        sessionEventSchema.parse({
          type: event.type,
          payload: event.payload,
          eventId: randomUUID(),
          sessionId: sessionIdInput,
          sequence: existingEvents.length + index + 1,
          occurredAt: new Date().toISOString(),
        }),
      );

      eventsBySession.set(sessionIdInput, [...existingEvents, ...nextEvents]);
      return nextEvents.map(cloneEvent);
    },

    async read(
      sessionIdInput: string,
      optionsInput?: { readonly afterSequence?: number },
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);

      const sessionIdResult = sessionIdSchema.safeParse(sessionIdInput);
      const optionsResult = readSessionEventsOptionsSchema.safeParse(optionsInput ?? {});
      if (!sessionIdResult.success || !optionsResult.success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }

      const afterSequence = optionsResult.data.afterSequence ?? 0;
      return (eventsBySession.get(sessionIdInput) ?? [])
        .filter((event) => event.sequence > afterSequence)
        .map(cloneEvent);
    },

    async close(): Promise<void> {
      closed = true;
      eventsBySession.clear();
    },
  };
}
