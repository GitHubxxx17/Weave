import type { TurnRequestMetadata } from '@weave/protocol';
import type { NewSessionEvent, SessionEvent } from './events.js';
import type { ForkedSessionEvent } from './store.js';
import { projectAgentExecutionQueue } from './execution-events.js';
import { projectMessageFileContexts } from './file-context-projection.js';
import { projectSession } from './projection.js';
import { projectMessageWorkspaceContexts } from './workspace-context-projection.js';

export type SessionForkErrorCode =
  | 'session-fork-turn-not-found'
  | 'session-fork-turn-incomplete'
  | 'session-fork-history-unfinished'
  | 'session-fork-task-session'
  | 'session-fork-settings-unavailable'
  | 'session-fork-history-invalid';

/** Why a Session cannot be forked at the requested Turn. */
export class SessionForkError extends Error {
  readonly code: SessionForkErrorCode;
  constructor(code: SessionForkErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SessionForkError';
    this.code = code;
  }
}

export interface SessionForkOptions {
  /** Id of the Session being forked. */
  readonly sessionId: string;
  /** The Turn whose user message is replaced; history before it is copied. */
  readonly turnId: string;
  /** Title of the new Session. */
  readonly title: string;
}

export interface SessionForkPlan {
  /** The complete first batch of the new Session, starting with `session.created`. */
  readonly events: readonly ForkedSessionEvent[];
  /** Model, reasoning effort and permission mode of the forked Turn, reused for the new first Turn. */
  readonly request: TurnRequestMetadata;
  readonly copiedTurns: number;
}

/** Event types copied verbatim. Everything else is dropped or handled explicitly below. */
const copiedTypes = new Set<string>([
  'message.created',
  'turn.started',
  'turn.completed',
  'step.started',
  'step.completed',
  'tool-call.created',
  'tool-result.created',
  'skill.content',
  'skill.catalog-applied',
  'skill.requested',
  'skill.failed',
  'skill.applied',
  'prompt.section-content',
  'prompt.sections-applied',
  'agent.selected',
  'context.compacted',
]);

/**
 * Plans the new Session of "edit a message and fork from there".
 *
 * Pure: the Session before the chosen user message is copied as new events
 * (the original log is untouched). Pending approvals, the queue, running
 * executions, sub-task Sessions and facts about file changes are not copied.
 * An execution is kept only when its Turn started before the cut, and its
 * `accepted`/`claimed` facts are re-emitted next to the first fact that needs
 * them so the copied log is a valid, empty-queue history of its own.
 */
export function planSessionFork(
  events: readonly SessionEvent[],
  options: SessionForkOptions,
): SessionForkPlan {
  if (events.some((event) => event.type === 'agent.task.origin'))
    throw new SessionForkError('session-fork-task-session', 'A sub-task Session cannot be forked');
  let source;
  try {
    source = projectSession(events);
  } catch (cause) {
    throw new SessionForkError('session-fork-history-invalid', 'The Session history is invalid', {
      cause,
    });
  }
  const turn = source.turns.find((item) => item.turnId === options.turnId);
  if (turn === undefined)
    throw new SessionForkError('session-fork-turn-not-found', 'The Turn does not exist');
  if (turn.status === 'running')
    throw new SessionForkError('session-fork-turn-incomplete', 'The Turn is still running');
  if (turn.userMessageId === undefined)
    throw new SessionForkError(
      'session-fork-history-invalid',
      'The Turn has no recorded user message',
    );
  if (turn.request === undefined)
    throw new SessionForkError(
      'session-fork-settings-unavailable',
      'The Turn did not record its request settings',
    );
  const cut = events.findIndex(
    (event) => event.type === 'message.created' && event.payload.messageId === turn.userMessageId,
  );
  if (cut < 0)
    throw new SessionForkError('session-fork-history-invalid', 'The Turn user message is missing');
  const prefix = events.slice(0, cut);

  // Pass 1: which executions belong to the copied history.
  const startedTurns = new Set<string>();
  const completedTurns = new Set<string>();
  const executionOfTurn = new Map<string, string>();
  const included = new Set<string>();
  const finished = new Set<string>();
  for (const event of prefix) {
    if (event.type === 'turn.started') {
      startedTurns.add(event.payload.turnId);
      if (event.payload.executionId !== undefined) {
        included.add(event.payload.executionId);
        executionOfTurn.set(event.payload.turnId, event.payload.executionId);
      }
    } else if (event.type === 'turn.completed') completedTurns.add(event.payload.turnId);
    else if (event.type === 'execution.finished') finished.add(event.payload.executionId);
  }
  for (const id of startedTurns)
    if (!completedTurns.has(id))
      throw new SessionForkError(
        'session-fork-history-unfinished',
        'An earlier Turn has not finished',
      );
  // A message inserted into a copied Turn travels with it.
  for (const event of prefix)
    if (
      event.type === 'execution.finished' &&
      event.payload.insertedInto !== undefined &&
      included.has(event.payload.insertedInto.executionId)
    )
      included.add(event.payload.executionId);
  const acceptedPayloads = new Map<string, Extract<SessionEvent, { type: 'execution.accepted' }>>();
  const executionOfMessage = new Map<string, string>();
  for (const event of prefix)
    if (event.type === 'execution.accepted' && included.has(event.payload.executionId)) {
      acceptedPayloads.set(event.payload.executionId, event);
      executionOfMessage.set(event.payload.userMessageId, event.payload.executionId);
    }

  // Pass 2: emit in log order. Sequence numbers are renumbered by the store, so
  // facts that point at a sequence (compaction cover) are remapped here.
  // `session.created` has no time: the new Session starts now. Every copied fact keeps the
  // time it originally had; a fact re-emitted next to a later one is lifted to that time so
  // the batch never goes back in time.
  const output: ForkedSessionEvent[] = [
    {
      type: 'session.created',
      payload: {
        title: options.title,
        forkedFrom: { sessionId: options.sessionId, turnId: options.turnId },
      },
    },
  ];
  let sourceTime = '';
  let lastStamp = '';
  const emit = (event: NewSessionEvent, at: string = sourceTime): void => {
    if (at > lastStamp) lastStamp = at;
    output.push({ ...event, occurredAt: lastStamp } as ForkedSessionEvent);
  };
  const newSequenceOfMessage = new Map<number, number>();
  const emittedAccepted = new Set<string>();
  const emitAccepted = (executionId: string): void => {
    if (emittedAccepted.has(executionId)) return;
    const accepted = acceptedPayloads.get(executionId);
    if (accepted === undefined) return;
    emittedAccepted.add(executionId);
    emit(
      {
        type: 'execution.accepted',
        payload: { ...structuredClone(accepted.payload), forkCopy: true },
      } as NewSessionEvent,
      accepted.occurredAt,
    );
  };
  let copiedTurns = 0;
  for (const event of prefix) {
    sourceTime = event.occurredAt;
    if (event.type === 'execution.accepted') continue;
    if (event.type === 'execution.claimed') {
      if (!included.has(event.payload.executionId)) continue;
      emitAccepted(event.payload.executionId);
      emit({ type: 'execution.claimed', payload: structuredClone(event.payload) });
      continue;
    }
    if (event.type === 'execution.finished') {
      if (!included.has(event.payload.executionId)) continue;
      emitAccepted(event.payload.executionId);
      emit({
        type: 'execution.finished',
        payload: structuredClone(event.payload),
      } as NewSessionEvent);
      continue;
    }
    if (!copiedTypes.has(event.type)) continue;
    if (event.type === 'message.created') {
      const owner = executionOfMessage.get(event.payload.messageId);
      if (owner !== undefined) emitAccepted(owner);
      emit({ type: 'message.created', payload: structuredClone(event.payload) });
      newSequenceOfMessage.set(event.sequence, output.length);
      continue;
    }
    if (event.type === 'context.compacted') {
      const covered = newSequenceOfMessage.get(event.payload.coveredThroughSequence);
      if (covered === undefined)
        throw new SessionForkError(
          'session-fork-history-invalid',
          'A compaction covers a message that is not copied',
        );
      emit({
        type: 'context.compacted',
        payload: { ...structuredClone(event.payload), coveredThroughSequence: covered },
      });
      continue;
    }
    emit({ type: event.type, payload: structuredClone(event.payload) } as NewSessionEvent);
    if (event.type === 'turn.started') copiedTurns += 1;
    if (event.type === 'turn.completed') {
      // A finish lost to a crash would leave the copied execution active forever.
      const executionId = executionOfTurn.get(event.payload.turnId);
      if (executionId !== undefined && !finished.has(executionId)) {
        emitAccepted(executionId);
        emit({
          type: 'execution.finished',
          payload: {
            executionId,
            status: event.payload.status,
            ...(event.payload.reason === undefined ? {} : { reason: event.payload.reason }),
          },
        });
      }
    }
  }

  // The copy must be a valid history on its own, with nothing running or queued.
  try {
    const stamp = new Date().toISOString();
    const synthetic = output.map(
      (event, index) =>
        ({
          eventId: `fork-check-${index + 1}`,
          sessionId: 'fork-check',
          sequence: index + 1,
          occurredAt: stamp,
          type: event.type,
          payload: event.payload,
        }) as SessionEvent,
    );
    const projected = projectSession(synthetic);
    const queue = projectAgentExecutionQueue(synthetic);
    projectMessageFileContexts(synthetic);
    projectMessageWorkspaceContexts(synthetic);
    if (
      queue.active !== null ||
      queue.queued.length > 0 ||
      projected.turns.some((item) => item.status === 'running')
    )
      throw new Error('The copied history is not idle');
  } catch (cause) {
    throw new SessionForkError(
      'session-fork-history-invalid',
      'The history before the message cannot be copied as a valid Session',
      { cause },
    );
  }
  return { events: output, request: structuredClone(turn.request), copiedTurns };
}
