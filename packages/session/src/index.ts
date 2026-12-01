/**
 * Public API for durable Session events and Session projections.
 *
 * Implementations are added in focused modules so callers can depend on the
 * event contract without importing SQLite-specific details.
 */

export {
  isPluginEventType,
  newSessionEventSchema,
  pluginEventTypePattern,
  sessionEventPayloadSchema,
  sessionEventSchema,
} from './events.js';
export type { NewSessionEvent, PluginEventType, SessionEvent, SessionEventType } from './events.js';

export {
  agentTaskAcceptedPayloadSchema,
  agentTaskCancelRequestedPayloadSchema,
  agentTaskDispatchedPayloadSchema,
  agentTaskFactDigest,
  agentTaskOriginPayloadSchema,
  agentTaskSettledPayloadSchema,
  agentTaskStartedPayloadSchema,
  agentTasksStopRequestedPayloadSchema,
} from './agent-task-events.js';
export type {
  AgentTaskAccepted,
  AgentTaskCancelRequested,
  AgentTaskDispatched,
  AgentTaskOrigin,
  AgentTaskProject,
  AgentTaskSettled,
  AgentTaskStarted,
  AgentTaskToolIdentity,
  AgentTasksStopRequested,
} from './agent-task-events.js';
export type { SessionAgentTask, SessionAgentTasks } from './agent-task-projection.js';

export { readSessionEventsOptionsSchema, sessionIdSchema, SessionStoreError } from './store.js';
export type { ForkedSessionEvent, SessionEventStore, SessionStoreErrorCode } from './store.js';

export { createInMemorySessionEventStore } from './memory-store.js';

export { codePointLength, maxIndexedTextLength, maxSearchDocuments } from './search-index.js';
export type {
  SearchDocument,
  SearchDocumentKind,
  SessionSearchIndex,
  SessionSearchQuery,
} from './search-index.js';

export {
  boundCodePoints,
  executionAcceptanceCursorSchema,
  maxExecutionAcceptancePage,
} from './execution-history.js';
export type {
  ExecutionAcceptance,
  ExecutionAcceptanceCursor,
  ExecutionAcceptanceQuery,
  ExecutionFinishedFact,
  ExecutionLifecycleFacts,
  SessionExecutionHistoryReader,
} from './execution-history.js';

export {
  createSqliteSessionEventStore,
  sqliteSessionEventStoreOptionsSchema,
} from './sqlite-store.js';
export type { SqliteSessionEventStoreOptions } from './sqlite-store.js';

export { projectSession, SessionProjectionError, sumTokenUsage } from './projection.js';
export { planSessionFork, SessionForkError } from './session-fork.js';
export type { SessionForkErrorCode, SessionForkOptions, SessionForkPlan } from './session-fork.js';
export type { SessionForkedFrom } from './events.js';
export { compactionTriggerSchema } from './context-compaction-events.js';
export type { CompactionTrigger } from './context-compaction-events.js';
export type {
  SessionCompaction,
  SessionMessage,
  SessionProjection,
  SessionProjectionErrorCode,
  SessionStep,
  SessionToolCall,
  SessionToolResult,
  SessionTurn,
  SessionTurnSkills,
} from './projection.js';

export { createSessionProjectionCache } from './projection-cache.js';
export type { SessionProjectionCache, SessionProjectionCacheOptions } from './projection-cache.js';

export { collectFileUndo, fileUndoForTurn } from './file-undo.js';
export type { FileSnapshot, TurnFileUndo } from './file-undo.js';

export type { SkillApplication, SkillFailure } from './skill-events.js';
export {
  agentExecutionInputSchema,
  executionAcceptedPayloadSchema,
  projectAgentExecutions,
  projectAgentExecutionQueue,
} from './execution-events.js';
export type {
  AgentExecutionInput,
  SessionExecution,
  SessionExecutionMetadata,
  SessionExecutionQueue,
} from './execution-events.js';

export type { FileUndoResult } from './file-undo-events.js';

export { collectSafeFileUndo } from './safe-file-undo.js';
export type { SafeFileSnapshot } from './safe-file-undo.js';

export { capturedFileContextSchema, fileAttachmentSummaries } from './file-context.js';
export type { CapturedFile, CapturedFileContext } from './file-context.js';
export { projectMessageFileContexts } from './file-context-projection.js';
export {
  capturedWorkspaceContextSchema,
  workspaceContextMatches,
  workspaceContextSummaries,
} from './workspace-context.js';
export type { CapturedContextSnapshot, CapturedWorkspaceContext } from './workspace-context.js';
export { projectMessageWorkspaceContexts } from './workspace-context-projection.js';
