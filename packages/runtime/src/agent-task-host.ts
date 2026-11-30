import type {
  AgentRef,
  TaskAccess,
  TaskIsolation,
  TaskPreparationReason,
  TaskStopReason,
} from '@weave/protocol';
import type { AgentTaskAccepted } from '@weave/session';
import type { TaskLaunchAuthority, TaskRunnerLease } from './agent-task-execution.js';
import type { BoundTaskIdentity, TaskProjectRelation } from './agent-task-types.js';
import type { ToolExecutionContext } from './tool-types.js';

/** A custom Agent a task runs: its identity for the record, its prompt text and its tool whitelist. */
export interface ResolvedTaskAgent {
  readonly ref: AgentRef;
  readonly displayName: string;
  /** Appended after the default system prompt of the run. */
  readonly prompt: string;
  readonly allowTool: (name: string) => boolean;
}

export interface AgentTaskLifetime {
  readonly signal: AbortSignal;
  getStopReason(): TaskStopReason | undefined;
  /** Permanently closes starts before submitting any durable work outside the caller's gate. */
  requestStop(reason: TaskStopReason): void;
}

export interface AgentTaskReservation {
  readonly project: AgentTaskAccepted['project'];
  readonly tools: AgentTaskAccepted['tools'];
  assertCanStartSync(): void;
  checkpoint(): Promise<void>;
  createExact(accepted: AgentTaskAccepted, parentAcceptedSequence: number): Promise<void>;
  attachExact(accepted: AgentTaskAccepted): Promise<void>;
  withLaunchAuthority<T>(operation: () => Promise<T>): Promise<T>;
  bindRunner(authority: TaskLaunchAuthority): TaskRunnerLease;
  /** Idempotent, synchronous fence that leaves cooperative abort to the task lifetime. */
  closeStarts(reason: TaskStopReason): void;
  /** Idempotent release of the Project and Generation pin. */
  release(): void;
  /** Best effort: removes resources made for a task that was never accepted. */
  abandon?(): Promise<void>;
}

export interface AgentTaskHost {
  /** Authenticates the genuine invocation, captures the Project and retains the running Generation. */
  reserve(input: {
    readonly context: ToolExecutionContext;
    readonly child: BoundTaskIdentity;
    readonly access: TaskAccess;
    /** Only "worktree" is ever passed; omitted means the shared Project folder. */
    readonly isolation?: Extract<TaskIsolation, 'worktree'>;
    /** The custom Agent the task runs; its whitelist narrows the child's tools. */
    readonly agent?: ResolvedTaskAgent;
    readonly lifetime: AgentTaskLifetime;
  }): Promise<AgentTaskReservation>;
  projectRelation(accepted: AgentTaskAccepted): Promise<TaskProjectRelation>;
}

export class AgentTaskHostError extends Error {
  constructor(
    readonly reason: TaskPreparationReason,
    options?: ErrorOptions,
  ) {
    super('The task host could not continue materialization', options);
    this.name = 'AgentTaskHostError';
  }
}

/** The host cannot give a task the isolation it asked for. The message is safe to show to the model. */
export class AgentTaskIsolationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AgentTaskIsolationError';
  }
}
