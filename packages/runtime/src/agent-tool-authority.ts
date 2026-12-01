import type { AgentRef, ToolDefinition as PublicToolDefinition } from '@weave/protocol';
import { agentTaskFactDigest, type AgentTaskToolIdentity } from '@weave/session';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AgentRunError, type AgentRunRequest } from './agent-types.js';
import type { CreateApprovalRequestInput } from './approval-types.js';
import type { ToolRegistry } from './tool-registry.js';
import {
  ToolExecutionError,
  type RegisteredToolDefinition,
  type ToolDenialReason,
  type ToolExecutionContext,
  type ToolExecutionRequest,
  type ToolPermissionMode,
} from './tool-types.js';

declare const authorityBrand: unique symbol;

/** Host-only identity for one Runner invocation. */
export type AgentToolAuthority = { readonly [authorityBrand]: true };

export interface AgentToolRunIdentity {
  readonly sessionId: string;
  readonly executionId: string;
  readonly turnId: string;
  readonly userMessageId: string;
}

export interface AgentToolAuthoritySettings {
  readonly provider: string;
  readonly model: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly reasoningEffort?: string;
  readonly permissionMode: ToolPermissionMode;
  readonly useProviderDefaults: false;
  /** Custom Agent of the run; its tool whitelist is already applied to `tools`. */
  readonly agent?: AgentRef;
}

export interface AgentToolAuthorityView {
  readonly identity: AgentToolRunIdentity;
  readonly settings: AgentToolAuthoritySettings;
  readonly tools: readonly AgentTaskToolIdentity[];
}

export interface AgentToolInvocationAuthority extends AgentToolAuthorityView {
  readonly toolCallId: string;
  readonly toolName: string;
}

export interface AgentToolAuthorityLifetime {
  readonly identity: AgentToolRunIdentity;
  /** A cheap synchronous host fence. The Runner's own lifetime is checked independently. */
  readonly isLive?: (() => boolean) | undefined;
  /** Checks any additional host authority before policy, approval summary and execution. */
  readonly checkpoint?: ((context: ToolExecutionContext) => void | Promise<void>) | undefined;
}

export interface CreateAgentToolAuthorityOptions extends AgentToolAuthorityLifetime {
  readonly registry: ToolRegistry;
  readonly ownerOf: (tool: RegisteredToolDefinition) => string | undefined;
  /** Synchronous host classification, captured once for each exact root entry. */
  readonly rootOnlyTool?: ((tool: RegisteredToolDefinition) => boolean) | undefined;
  /**
   * Custom Agent whitelist. A tool it rejects is neither listed to the model nor
   * executable, so a made-up call is refused by the Pipeline. It can only narrow.
   */
  readonly allowTool?: ((name: string) => boolean) | undefined;
  /** Display name of that Agent, used only in the refusal message. */
  readonly agentName?: string | undefined;
  /**
   * `off` leaves the child task tools out of this run, so the model is not offered them
   * and the Pipeline refuses a call to one. Absent or `auto` changes nothing.
   */
  readonly delegation?: 'auto' | 'off' | undefined;
}

export interface DeriveAgentToolAuthorityOptions extends AgentToolAuthorityLifetime {
  readonly access: 'read-only' | 'workspace';
  /** Child Agent: its whitelist intersects the parent's tools, and the child's settings name it. */
  readonly agent?: AgentRef | undefined;
  readonly allowTool?: ((name: string) => boolean) | undefined;
  readonly agentName?: string | undefined;
}

type InstructionTool = PublicToolDefinition & { readonly readOnly: boolean };

interface CapturedTool {
  readonly definition: RegisteredToolDefinition;
  readonly publicTool: InstructionTool;
  readonly identity: AgentTaskToolIdentity;
  readonly rootOnly: boolean;
}

interface RunState {
  readonly signal: AbortSignal;
  invocation?: ToolExecutionRequest;
}

interface AuthorityState {
  readonly identity: AgentToolRunIdentity;
  readonly registry: ToolRegistry;
  readonly ownerOf: CreateAgentToolAuthorityOptions['ownerOf'];
  readonly isLive: AgentToolAuthorityLifetime['isLive'];
  readonly checkpoint: AgentToolAuthorityLifetime['checkpoint'];
  readonly entries: ReadonlyMap<string, CapturedTool>;
  readonly tools: readonly AgentTaskToolIdentity[];
  readonly parentSessionId?: string;
  /** Registered tools the authority leaves out, and which rule left them out. */
  readonly excluded: ReadonlyMap<string, ToolDenialReason>;
  readonly agentId?: string;
  readonly agentName?: string;
  settings?: AgentToolAuthoritySettings;
  active?: RunState;
}

const authorities = new WeakMap<AgentToolAuthority, AuthorityState>();
const spent = new WeakSet<AgentToolAuthority>();
const activeExecutions = new WeakMap<ToolExecutionContext, ToolExecutionRequest>();
const taskToolNames = new Set([
  'agent_spawn',
  'agent_status',
  'agent_wait',
  'agent_cancel',
  'agent_apply_task_changes',
  'agent_discard_task_changes',
]);
/** The tools a run needs to start and manage child tasks; the Studio switch `off` withholds them. */
const delegationToolNames: ReadonlySet<string> = new Set([
  'agent_spawn',
  'agent_status',
  'agent_wait',
  'agent_cancel',
]);
const jsonSchema = z.json();

function freezeJson<T extends z.infer<typeof jsonSchema>>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freezeJson(item);
    Object.freeze(value);
  }
  return value;
}

function publicTool(definition: RegisteredToolDefinition): InstructionTool {
  const input: unknown = structuredClone(definition.parameters);
  const parameters = jsonSchema.parse(input);
  if (!isDeepStrictEqual(input, parameters)) throw new TypeError('Tool parameters must be JSON');
  return Object.freeze({
    name: definition.name,
    description: definition.description,
    parameters: freezeJson(parameters),
    readOnly: definition.readOnly === true,
  });
}

function mint(
  options: CreateAgentToolAuthorityOptions,
  entries: ReadonlyMap<string, CapturedTool>,
  excluded: ReadonlyMap<string, ToolDenialReason>,
  agent: { readonly id?: string | undefined; readonly name?: string | undefined },
  parentSessionId?: string,
  settings?: AgentToolAuthoritySettings,
): AgentToolAuthority {
  const token = Object.freeze({}) as AgentToolAuthority;
  authorities.set(token, {
    identity: Object.freeze({ ...options.identity }),
    registry: options.registry,
    ownerOf: options.ownerOf,
    isLive: options.isLive,
    checkpoint: options.checkpoint,
    entries,
    excluded,
    ...(agent.id === undefined ? {} : { agentId: agent.id }),
    ...(agent.name === undefined ? {} : { agentName: agent.name }),
    tools: Object.freeze([...entries.values()].map((entry) => entry.identity)),
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    ...(settings === undefined ? {} : { settings }),
  });
  return token;
}

/** Captures the tools registered in the actual running Generation. */
export function createAgentToolAuthority(
  options: CreateAgentToolAuthorityOptions,
): AgentToolAuthority {
  const entries = new Map<string, CapturedTool>();
  const excluded = new Map<string, ToolDenialReason>();
  for (const definition of options.registry.list()) {
    if (options.delegation === 'off' && delegationToolNames.has(definition.name)) {
      excluded.set(definition.name, 'run-authority');
      continue;
    }
    if (options.allowTool?.(definition.name) === false) {
      excluded.set(definition.name, 'agent-allowlist');
      continue;
    }
    const ownerId = options.ownerOf(definition);
    if (
      !ownerId ||
      entries.has(definition.name) ||
      options.registry.get(definition.name) !== definition
    ) {
      throw new TypeError('Tool registry ownership cannot be verified');
    }
    const snapshot = publicTool(definition);
    const rootOnly = options.rootOnlyTool?.(definition) ?? false;
    if (typeof rootOnly !== 'boolean') {
      throw new TypeError('Root-only tool classification must be synchronous');
    }
    entries.set(snapshot.name, {
      definition,
      publicTool: snapshot,
      rootOnly,
      identity: Object.freeze({
        ownerId,
        name: snapshot.name,
        definitionDigest: agentTaskFactDigest(snapshot),
      }),
    });
  }
  return mint(options, entries, excluded, { name: options.agentName });
}

function denied(): ToolExecutionError {
  return new ToolExecutionError(
    'tool-not-permitted',
    'The tool is outside the active run authority',
    { reason: 'run-authority' },
  );
}

const maxListedTools = 20;

/** Names the rule that refused a registered tool, for the model and for the UI. */
function deniedByScope(state: AuthorityState, toolName: string): ToolExecutionError {
  const reason = state.excluded.get(toolName);
  if (reason === undefined) return denied();
  const names = [...state.entries.keys()].sort();
  const listed = names.slice(0, maxListedTools).join('、');
  const available =
    names.length === 0
      ? '当前没有可用工具'
      : `可用工具：${listed}${names.length > maxListedTools ? `等共 ${names.length} 个` : ''}`;
  if (reason === 'run-authority')
    return new ToolExecutionError(
      'tool-not-permitted',
      `当前设置已关闭自动派发子任务，本轮不能使用工具 ${toolName}；${available}`,
      { reason },
    );
  const agentId = state.agentId ?? state.settings?.agent?.id;
  const agent = state.agentName === undefined ? 'Agent' : `Agent「${state.agentName}」`;
  const message =
    reason === 'agent-allowlist'
      ? `当前 ${agent}不允许使用工具 ${toolName}；${available}`
      : `当前子任务的权限范围不包含工具 ${toolName}（它受父任务和 ${agent}的权限交集限制）；${available}`;
  return new ToolExecutionError('tool-not-permitted', message, {
    reason,
    ...(agentId === undefined ? {} : { agentId }),
    ...(state.agentName === undefined ? {} : { agentName: state.agentName }),
  });
}

function live(state: AuthorityState): RunState | undefined {
  const run = state.active;
  if (run === undefined || run.signal.aborted || state.isLive?.() === false) return undefined;
  return run;
}

function boundCall(request: ToolExecutionRequest): AuthorityState {
  const token = request.toolAuthority;
  const state = token === undefined ? undefined : authorities.get(token);
  try {
    const original = state === undefined ? undefined : live(state)?.invocation;
    if (
      original !== undefined &&
      original.sessionId === request.sessionId &&
      original.executionId === request.executionId &&
      original.turnId === request.turnId &&
      original.toolCallId === request.toolCallId &&
      original.name === request.name &&
      original.signal === request.signal &&
      original.permissionMode === request.permissionMode
    )
      return state!;
  } catch (cause: unknown) {
    throw new ToolExecutionError('tool-not-permitted', 'Tool run authority could not be checked', {
      cause,
    });
  }
  throw denied();
}

/** Reads the public snapshot for a genuine host token, including a child before its first start. */
export function describeAgentToolAuthority(token: AgentToolAuthority): AgentToolAuthorityView {
  const state = authorities.get(token);
  if (state?.settings === undefined) throw denied();
  return Object.freeze({ identity: state.identity, tools: state.tools, settings: state.settings });
}

/** Verifies that context is the exact, still-executing Pipeline call. */
export function readAgentToolAuthority(
  context: ToolExecutionContext,
): AgentToolInvocationAuthority {
  const request = activeExecutions.get(context);
  if (request === undefined || context.signal.aborted) throw denied();
  return readAgentToolInvocation(request);
}

/** Internal host reader; the Pipeline owns the request binding. */
export function readAgentToolInvocation(
  request: ToolExecutionRequest,
): AgentToolInvocationAuthority {
  const state = boundCall(request);
  assertAuthorizedTool(request, state.registry, state.registry.get(request.name));
  return Object.freeze({
    ...describeAgentToolAuthority(request.toolAuthority!),
    toolCallId: request.toolCallId,
    toolName: request.name,
  });
}

/** Narrows the exact root tools during a genuine agent_spawn invocation. */
export function deriveAgentToolAuthority(
  context: ToolExecutionContext,
  options: DeriveAgentToolAuthorityOptions,
): AgentToolAuthority {
  const parent = readAgentToolAuthority(context);
  const state = authorities.get(context.toolAuthority!)!;
  if (state.parentSessionId !== undefined || parent.toolName !== 'agent_spawn') throw denied();
  const entries = new Map<string, CapturedTool>();
  // Anything the parent already lacked is outside the intersection too.
  const excluded = new Map<string, ToolDenialReason>(
    [...state.excluded.keys()].map((name) => [
      name,
      options.allowTool?.(name) === false ? 'agent-allowlist' : 'task-scope',
    ]),
  );
  for (const [name, entry] of state.entries) {
    if (options.allowTool?.(name) === false) excluded.set(name, 'agent-allowlist');
    else if (
      entry.rootOnly ||
      taskToolNames.has(name) ||
      (options.access === 'read-only' && !entry.publicTool.readOnly)
    )
      excluded.set(name, 'task-scope');
    else entries.set(name, entry);
  }
  // A child never inherits the parent's Agent: it runs the one the spawn asked for, or the default.
  const { agent: _parentAgent, ...inherited } = parent.settings;
  void _parentAgent;
  return mint(
    { ...options, registry: state.registry, ownerOf: state.ownerOf },
    entries,
    excluded,
    { id: options.agent?.id, name: options.agentName },
    parent.identity.sessionId,
    options.agent === undefined ? inherited : { ...inherited, agent: options.agent },
  );
}

/** Attaches a token to exactly one execution at the Runner's real start. */
export function activateAgentToolAuthority(
  request: AgentRunRequest,
  registry: ToolRegistry | undefined,
  settings: AgentToolAuthoritySettings,
  signal: AbortSignal,
): (() => void) | undefined {
  if (request.toolAuthority === undefined) return undefined;
  const state = authorities.get(request.toolAuthority);
  const identity = request.executionIdentity;
  if (
    state === undefined ||
    spent.has(request.toolAuthority) ||
    state.active !== undefined ||
    state.registry !== registry ||
    state.identity.sessionId !== request.sessionId ||
    state.identity.executionId !== identity?.executionId ||
    state.identity.turnId !== identity.turnId ||
    state.identity.userMessageId !== identity.userMessageId ||
    (state.parentSessionId !== undefined &&
      (!isDeepStrictEqual(state.settings, settings) || request.useProviderDefaults !== false)) ||
    state.isLive?.() === false ||
    signal.aborted
  ) {
    throw new AgentRunError('agent-invalid-input', 'The run does not match its tool authority');
  }
  const capturedSettings = Object.freeze({ ...settings });
  state.settings = capturedSettings;
  state.active = { signal };
  return () => {
    delete state.active;
    spent.add(request.toolAuthority!);
  };
}

export function agentToolAuthorityParent(
  token: AgentToolAuthority | undefined,
): string | undefined {
  if (token === undefined) return undefined;
  const state = authorities.get(token);
  if (state === undefined || live(state) === undefined) throw denied();
  return state.parentSessionId;
}

export function agentToolInstructionView(token: AgentToolAuthority): readonly InstructionTool[] {
  const state = authorities.get(token);
  if (state === undefined || spent.has(token) || live(state) === undefined) throw denied();
  return Object.freeze([...state.entries.values()].map((entry) => entry.publicTool));
}

/** Commits only the call currently being executed by the Runner. */
export async function withAgentToolInvocation<T>(
  request: ToolExecutionRequest,
  invoke: () => Promise<T>,
): Promise<T> {
  if (request.toolAuthority === undefined) return invoke();
  const state = authorities.get(request.toolAuthority);
  const run = state === undefined ? undefined : live(state);
  if (run === undefined || run.invocation !== undefined) throw denied();
  run.invocation = Object.freeze({ ...request });
  try {
    return await invoke();
  } finally {
    delete run.invocation;
  }
}

export function assertAuthorizedTool(
  request: ToolExecutionRequest,
  registry: ToolRegistry,
  definition: RegisteredToolDefinition | undefined,
): AuthorityState | undefined {
  if (request.toolAuthority === undefined) return undefined;
  const state = boundCall(request);
  if (state.registry !== registry) throw denied();
  const entry = state.entries.get(request.name);
  if (entry === undefined && definition === undefined && state.parentSessionId === undefined) {
    throw new ToolExecutionError('tool-not-found', `Tool "${request.name}" was not found`);
  }
  if (entry === undefined && definition !== undefined) throw deniedByScope(state, request.name);
  if (entry === undefined || definition === undefined || entry.definition !== definition) {
    throw denied();
  }
  try {
    if (
      state.ownerOf(definition) === entry.identity.ownerId &&
      agentTaskFactDigest(publicTool(definition)) === entry.identity.definitionDigest
    )
      return state;
  } catch (cause: unknown) {
    throw new ToolExecutionError(
      'tool-not-permitted',
      'Registered tool authority could not be checked',
      { cause },
    );
  }
  throw denied();
}

/** Runs a cooperative host checkpoint without extending the call's lifetime. */
export function checkAgentToolCheckpoint(
  state: AuthorityState | undefined,
  context: ToolExecutionContext,
): void | Promise<void> {
  return state?.checkpoint?.(context);
}

export function beginAgentToolExecution(
  context: ToolExecutionContext,
  request: ToolExecutionRequest,
): () => void {
  if (context.toolAuthority === undefined) return () => {};
  activeExecutions.set(context, request);
  return () => {
    activeExecutions.delete(context);
  };
}

export function validateAgentProviderTools(
  token: AgentToolAuthority,
  tools: readonly PublicToolDefinition[] | undefined,
): void {
  const state = authorities.get(token);
  if (state === undefined || live(state) === undefined) {
    throw new AgentRunError(
      'agent-stream-protocol',
      'The model request has no active tool authority',
    );
  }
  const seen = new Set<string>();
  for (const tool of tools ?? []) {
    const entry = state.entries.get(tool.name);
    try {
      const parameters = jsonSchema.parse(tool.parameters);
      if (
        entry !== undefined &&
        !seen.has(tool.name) &&
        Object.keys(tool).length === 3 &&
        isDeepStrictEqual(parameters, tool.parameters) &&
        agentTaskFactDigest({ ...tool, readOnly: entry.publicTool.readOnly }) ===
          entry.identity.definitionDigest
      ) {
        seen.add(tool.name);
        continue;
      }
    } catch {
      // Invalid schema data is rejected along with all other alterations.
    }
    throw new AgentRunError(
      'agent-stream-protocol',
      'The model request changed the authorized tool definitions',
    );
  }
}

type ApprovalProvenance = Pick<AgentToolRunIdentity, 'executionId' | 'turnId'>;
const approvalProvenance = new WeakMap<CreateApprovalRequestInput, ApprovalProvenance>();

/** Records trusted attribution without adding a writable field to the Broker's input. */
export function bindToolApproval(
  input: CreateApprovalRequestInput,
  state: AuthorityState | undefined,
): CreateApprovalRequestInput {
  if (state !== undefined) {
    const { executionId, turnId } = state.identity;
    approvalProvenance.set(input, { executionId, turnId });
  }
  return input;
}

export function consumeToolApproval(
  input: CreateApprovalRequestInput,
): ApprovalProvenance | undefined {
  const provenance = approvalProvenance.get(input);
  approvalProvenance.delete(input);
  return provenance;
}
