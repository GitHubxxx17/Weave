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
  containsText,
  maxSearchDocuments,
  searchOperationFor,
  type SearchDocument,
} from './search-index.js';
import {
  forkImportTargetError,
  prepareForkedEvents,
  readSessionEventsOptionsSchema,
  sessionIdSchema,
  SessionStoreError,
  type ForkedSessionEvent,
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

    searchIndex: {
      mode: 'scan',
      async search(query) {
        requireOpen(closed);
        const limit = Math.min(Math.max(1, Math.trunc(query.limit)), maxSearchDocuments);
        const allowed = new Set(query.sessionIds);
        const found: { readonly at: string; readonly document: SearchDocument }[] = [];
        for (const [sessionId, events] of eventsBySession) {
          if (!allowed.has(sessionId)) continue;
          const titles = new Map<string, number>();
          for (const event of events) {
            const operation = searchOperationFor(event);
            if (operation?.op === 'title') titles.set('title', event.sequence);
          }
          for (const event of events) {
            const operation = searchOperationFor(event);
            if (operation === undefined || operation.op === 'delete') continue;
            if (!containsText(operation.text, query.text)) continue;
            if (operation.op === 'title') {
              if (titles.get('title') === event.sequence)
                found.push({
                  at: event.occurredAt,
                  document: { sessionId, kind: 'title', text: operation.text },
                });
              continue;
            }
            found.push({
              at: event.occurredAt,
              document: {
                sessionId,
                kind: operation.role,
                messageId: operation.messageId,
                text: operation.text,
              },
            });
          }
        }
        found.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
        return found.slice(0, limit).map((entry) => entry.document);
      },
      async catchUp() {
        requireOpen(closed);
        return { sessions: 0, documents: 0 };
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

    async importForkedEvents(
      sessionIdInput: string,
      eventsInput: readonly ForkedSessionEvent[],
    ): Promise<readonly SessionEvent[]> {
      requireOpen(closed);
      if (!sessionIdSchema.safeParse(sessionIdInput).success) {
        throw new SessionStoreError('session-store-invalid-input', invalidInputMessage);
      }
      const prepared = prepareForkedEvents(eventsInput, new Date());
      if ((eventsBySession.get(sessionIdInput) ?? []).length > 0) throw forkImportTargetError();
      const imported = prepared.map(({ event, occurredAt }, index) =>
        sessionEventSchema.parse({
          type: event.type,
          payload: event.payload,
          eventId: randomUUID(),
          sessionId: sessionIdInput,
          sequence: index + 1,
          occurredAt,
        }),
      );
      eventsBySession.set(sessionIdInput, imported);
      return imported.map(cloneEvent);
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
