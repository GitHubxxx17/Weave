import { createLlmProviderRegistry } from '@weave/llm';
import type { UserHooksPluginOptions } from '@weave/plugin-builtins';
import type { ServerRetrievalTools } from './retrieval-composition.js';
import type { ServerMemoryTools } from './memory-composition.js';
import {
  llmRequestHook,
  turnContextHook,
  turnEndHook,
  turnStartHook,
  type KernelPlugin,
  type PluginKernelOptions,
  type PluginSnapshot,
  type WeavePlugin,
} from '@weave/plugin';
import type { SessionEventStore } from '@weave/session';
import {
  AgentRunError,
  createApprovalBroker,
  createAgentRunner,
  createAgentToolAuthority,
  readAgentToolAuthority,
  ToolExecutionError,
  withWorkspaceMutation,
  createToolRegistry,
  createRuntime,
  createSessionEventStoreService,
  cachedLoginShellEnvironment,
  defaultCommandShell,
  type AgentRunner,
  type AgentRunRequest,
  type AgentRuntimeEvent,
  type AgentToolAuthority,
  type ResolvedTaskAgent,
  type ToolExecutionContext,
  type ApprovalBroker,
  type Runtime,
  type RuntimeService,
  type AgentContextOptions,
  type SessionEventStoreFactory,
} from '@weave/runtime';
import { createInMemorySessionEventStore } from '@weave/session';
import type { GenerationCommit, RunningGenerationScope } from '@weave/plugin-host';
import { createServerLlmProviders, type ServerLlmProviderSettings } from './llm-providers.js';
import { createAgentInstructions } from './agent-instructions.js';
import { assembleAgentKernel } from './agent-kernel.js';
import { type CommandListItem, type PluginListItem } from './plugin-catalog.js';
import { createPromptAudit } from './prompt-audit.js';
import { createProviderView } from './provider-view.js';
import {
  createServerHost,
  serverHostOf,
  type ServerGeneration,
  type ServerRuntime,
} from './server-host.js';
import { observeTurns } from './turn-observer.js';
import { createGenerationSkillCatalog } from './skill-catalog.js';
import { createTurnSkillController } from './skill-turns.js';
import { withSkillAuditPipeline } from './skill-audit.js';
import { serverHostVersion } from './host-version.js';
import type { AgentTaskWorkspaceBindings } from './agent-task-workspace.js';
import { ProjectFolderAuthorityError } from './project-folder-authority.js';
import type { AgentSummary } from '@weave/protocol';
import type { ResolvedAgent } from './agent-catalog.js';
import { bindAgentPrompt, boundAgentPrompt } from './agent-prompt-binding.js';

export type { ServerRuntime } from './server-host.js';

/** Approval Broker used by the local HTTP control plane. */
export const approvalBrokerService: RuntimeService<ApprovalBroker> = {
  key: Symbol('weave.server.approval-broker'),
  create: () => createApprovalBroker(),
};

/** Session Store selected by the local Server composition root. */
export const sessionEventStoreService = createSessionEventStoreService({
  create: () => createInMemorySessionEventStore(),
});

export interface ServerRuntimeOptions {
  readonly sessionStoreFactory?: SessionEventStoreFactory;
  readonly providerSettings?: ServerLlmProviderSettings;
}

/**
 * Upper bound for one tool call, including the time a protected tool waits for
 * Approval. Without it an unanswered Approval would block the turn forever.
 */
export const defaultToolTimeoutMs = 10 * 60 * 1000;

/** Where a run finds the custom Agents that apply to its Session's Project. */
export interface ServerAgentSource {
  list(
    sessionId: string,
    toolAuthority: AgentToolAuthority | undefined,
  ): Promise<readonly AgentSummary[]>;
  resolve(
    sessionId: string,
    toolAuthority: AgentToolAuthority | undefined,
    id: string,
  ): Promise<ResolvedAgent | undefined>;
}

/** The part of a resolved Agent a run and its children need. */
export function taskAgentOf(agent: ResolvedAgent): ResolvedTaskAgent {
  return {
    ref: agent.ref,
    displayName: agent.definition.displayName,
    prompt: agent.definition.prompt,
    allowTool: agent.allowTool,
  };
}

export interface ServerAgentRunnerOptions {
  /** Custom Agents; without it a request that names one fails. */
  readonly agents?: ServerAgentSource;
  readonly memory?: ServerMemoryTools;
  readonly retrieval?: ServerRetrievalTools;
  /** Product compatibility version passed to every generation's kernel. */
  readonly hostVersion?: string;
  /** Returns the absolute Workspace folder of a Session, when its Project has one. */
  readonly resolveWorkspaceRoot?: (sessionId: string) => Promise<string | undefined>;
  /** Shared by the current and retained Generations to resolve bound child Workspaces. */
  readonly agentTaskWorkspace?: AgentTaskWorkspaceBindings;
  /** Overrides {@link defaultToolTimeoutMs}; mainly for tests. */
  readonly toolTimeoutMs?: number;
  readonly toolResultMaxBytes?: number;
  readonly context?: AgentContextOptions;
  readonly skillsDirectory?: string | false;
  /** Model steps allowed per turn; the Runtime default applies when omitted. */
  readonly maxSteps?: number;
  /** Base environment for `run_command`; defaults to the login shell environment. */
  readonly commandEnvironment?: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
  /**
   * Kernel plugins registered into the per-runner kernel. They may contribute
   * tools to `weave.tools` and observe results through `weave.tools.result`.
   */
  readonly kernelPlugins?: readonly KernelPlugin[];
  /**
   * Decides which undeclared high-risk hooks the user confirmed; see
   * `PluginKernelOptions.hookConfirmation`.
   */
  readonly hookConfirmation?: PluginKernelOptions['hookConfirmation'];
  /**
   * The user's Hook configuration. `environment` and `resolveProjectDir`
   * default to the `run_command` environment and the Session's Workspace.
   */
  readonly userHooks?: Pick<UserHooksPluginOptions, 'source'> | undefined;
}

/**
 * Assembles the services used by the local server entry point.
 *
 * Without a `sessionStoreFactory` the runtime uses an In-Memory Session Store so
 * unit tests remain deterministic. The process entry point injects SQLite.
 *
 * The returned Runtime carries the Server's {@link ServerRuntime.serverHost}:
 * the registries, the registered plugins and the kernels of its Agent Runners.
 */
export function createServerRuntime(options: ServerRuntimeOptions = {}): ServerRuntime {
  const sessionStoreService =
    options.sessionStoreFactory === undefined
      ? sessionEventStoreService
      : createSessionEventStoreService({ create: options.sessionStoreFactory });
  const providerSettings = options.providerSettings ?? createServerLlmProviders();
  const serverHost = createServerHost({
    toolRegistry: createToolRegistry(),
    providerRegistry: providerSettings.registry,
    sessionStoreService,
  });
  const runtime = createRuntime({ services: [approvalBrokerService, sessionStoreService] });
  return Object.assign(runtime, { serverHost });
}

/**
 * Registers trusted in-process plugins before the Server creates its Agent Runner.
 *
 * Each plugin is validated now, with the errors the legacy registry raised, but
 * its tools and providers are contributed when the Agent Runner is created, so
 * registering after that point is rejected.
 */
export async function registerServerPlugins(
  runtime: Runtime,
  plugins: readonly WeavePlugin[] = [],
): Promise<readonly PluginSnapshot[]> {
  const host = serverHostOf(runtime);
  const snapshots: PluginSnapshot[] = [];
  for (const plugin of plugins) {
    snapshots.push(await host.registerPlugin(plugin));
  }
  return Object.freeze(snapshots);
}

/** Concurrent initial callers share one assembly; explicit replacements stay separate. */
const initialRunnerCreations = new WeakMap<object, Promise<AgentRunner>>();

type ServerRunningScope = RunningGenerationScope<AgentRunRequest, AgentRuntimeEvent>;
const authorityScopes = new WeakMap<AgentToolAuthority, ServerRunningScope>();

/** Internal task host port, usable only during the exact parent spawn call. */
export function retainAgentToolGeneration(context: ToolExecutionContext) {
  const invocation = readAgentToolAuthority(context);
  const scope =
    context.toolAuthority === undefined ? undefined : authorityScopes.get(context.toolAuthority);
  if (scope === undefined || invocation.toolName !== 'agent_spawn') {
    throw new Error('The current tool cannot retain its running Generation');
  }
  return scope.retain();
}

/**
 * Creates the Agent Runner after the Runtime has started.
 *
 * Tool assembly runs through the plugin kernel ({@link assembleAgentKernel}):
 * the registered plugins and the server's tools are contributed to a fresh
 * generation Tool Registry in model-facing order, and the Tool Pipeline is resolved from the
 * registry and Approval Broker. Plugins may also contribute system-prompt
 * sections, which the Agent's instructions append. Each tool call resolves the
 * Workspace of its Session; a Session whose Project has no folder gets
 * `workspace-file-unavailable`.
 */
export async function createServerAgentRunner(
  runtime: Runtime,
  options?: ServerAgentRunnerOptions,
): Promise<AgentRunner> {
  const host = serverHostOf(runtime);
  const existing = host.controller();
  if (existing !== undefined) return existing.runner;
  const pending = initialRunnerCreations.get(host);
  if (pending !== undefined) return pending;
  const creation = (async (): Promise<AgentRunner> => {
    const candidate = await assembleServerGeneration(runtime, options);
    host.initializeHostUiMembersSync(candidate.resources.plugins.map((plugin) => plugin.id));
    try {
      await replaceServerGeneration(runtime, candidate);
    } catch (error: unknown) {
      await Promise.resolve(candidate.dispose()).catch(() => undefined);
      throw error;
    }
    return host.controller()!.runner;
  })();
  initialRunnerCreations.set(host, creation);
  try {
    return await creation;
  } finally {
    initialRunnerCreations.delete(host);
  }
}

/** Assembles a private candidate. The caller owns it until successful publication. */
export async function assembleServerGeneration(
  runtime: Runtime,
  options: ServerAgentRunnerOptions = {},
): Promise<ServerGeneration> {
  const host = serverHostOf(runtime);
  const id = host.nextGenerationId();
  const toolRegistry = createToolRegistry();
  for (const tool of host.hostTools().list()) toolRegistry.register(tool);
  const pluginProviderRegistry = createLlmProviderRegistry();
  const providerRegistry = createProviderView(
    host.hostProviderRegistry,
    () => pluginProviderRegistry,
    'plugins',
    (id) => {
      if (host.hasProviderClaim(id)) throw new Error(`Provider "${id}" belongs to settings`);
    },
  );
  const sessionStore = runtime.get(host.sessionStoreService);
  const agentTaskWorkspace = options.agentTaskWorkspace;
  const resolveWorkspaceRoot = agentTaskWorkspace?.resolveRoot ?? options.resolveWorkspaceRoot;
  let skills: import('@weave/plugin').AttributedSkillContribution[] = [];
  const skillCatalog = createGenerationSkillCatalog({
    generation: id,
    resolveWorkspaceRoot,
    userDirectory: options.skillsDirectory,
    pluginSkills: () => skills,
  });
  const skillController = createTurnSkillController({
    catalog: skillCatalog,
    store: sessionStore,
    generation: id,
    ...(options.toolResultMaxBytes === undefined
      ? {}
      : { maxToolResultBytes: options.toolResultMaxBytes }),
  });
  const assembled = await assembleAgentKernel({
    hostVersion: options.hostVersion ?? serverHostVersion,
    toolRegistry,
    providerRegistry,
    approvalBroker: runtime.get(approvalBrokerService),
    sessionStore,
    timeoutMs: options.toolTimeoutMs ?? defaultToolTimeoutMs,
    skillPorts: skillController,
    toolResultMaxBytes: options.toolResultMaxBytes,
    resolveWorkspaceRoot,
    resolveWorkspace: agentTaskWorkspace?.resolveWorkspace,
    assertWorkspaceMutationCurrent: agentTaskWorkspace?.assertMutationCurrent,
    commandEnvironment: options.commandEnvironment,
    registeredPlugins: host.registeredPlugins(),
    kernelPlugins: options.kernelPlugins,
    hookConfirmation: options.hookConfirmation,
    ...(options.userHooks === undefined
      ? {}
      : {
          userHooks: {
            source: options.userHooks.source,
            environment:
              options.commandEnvironment ??
              (() => cachedLoginShellEnvironment(defaultCommandShell())),
            resolveProjectDir: (sessionId: string) =>
              Promise.resolve(resolveWorkspaceRoot?.(sessionId)),
          },
        }),
  });
  try {
    options.memory?.install(assembled.registerHostTool);
    options.retrieval?.install(assembled.registerHostTool);
    skills = [...assembled.skills];
    const { promptSections } = assembled;
    const { hooks } = assembled.kernel;
    // Turns are announced from the Session Store, which records every turn's start
    // and end, so the runner stays unaware of plugins. Without observers the
    // runner keeps the plain store.
    const runnerStore =
      hooks.count(turnStartHook) + hooks.count(turnEndHook) === 0
        ? sessionStore
        : observeTurns(sessionStore, {
            start: (info) => hooks.runObserve(turnStartHook, info),
            end: (info) => hooks.runObserve(turnEndHook, info),
          });
    // What plugins add to the prompt is recorded in the Session, with the Server's
    // own store because these are core events plugins cannot write.
    const promptAudit = createPromptAudit({ store: sessionStore, sections: promptSections });
    const baseInstructions = createAgentInstructions({
      tools: () => toolRegistry.list(),
      resolveWorkspaceRoot,
      extraSections: () => promptSections.map((section) => section.text),
    });

    const retainedStarts = new WeakMap<AgentToolAuthority, () => void>();
    /** Tells the model which custom Agent ids `agent_spawn` accepts. */
    const agentList = async (context: {
      readonly sessionId: string;
      readonly toolAuthority?: AgentToolAuthority | undefined;
      readonly tools?: readonly { readonly name: string }[] | undefined;
    }): Promise<string | undefined> => {
      const tools = context.tools ?? toolRegistry.list();
      if (options.agents === undefined || !tools.some((tool) => tool.name === 'agent_spawn'))
        return undefined;
      const agents = await options.agents.list(context.sessionId, context.toolAuthority);
      if (agents.length === 0) return undefined;
      return [
        '可用于 agent_spawn 的 agent 参数的自定义 Agent：',
        ...agents.map(
          (agent) =>
            `- ${agent.id}：${agent.displayName}${agent.description === '' ? '' : `，${agent.description}`}`,
        ),
      ].join('\n');
    };
    const runner = createAgentRunner({
      llmRegistry: providerRegistry,
      sessionStore: runnerStore,
      turnAdmission: async (sessionId, start, toolAuthority, signal) => {
        let root: string | undefined;
        try {
          root = await resolveWorkspaceRoot?.(sessionId, toolAuthority);
        } catch (cause) {
          if (
            signal.aborted &&
            (cause instanceof ProjectFolderAuthorityError ||
              (cause instanceof ToolExecutionError && cause.code === 'tool-not-permitted'))
          )
            throw new DOMException('The operation was aborted', 'AbortError');
          throw cause;
        }
        const startCurrent = () =>
          start(() => {
            try {
              agentTaskWorkspace?.assertRunCurrent(sessionId, toolAuthority);
              if (toolAuthority !== undefined) retainedStarts.get(toolAuthority)?.();
            } catch (cause) {
              if (signal.aborted) throw new DOMException('The operation was aborted', 'AbortError');
              throw cause;
            }
          });
        if (root === undefined) await startCurrent();
        else await withWorkspaceMutation(root, startCurrent);
      },
      toolRegistry,
      toolPipeline: withSkillAuditPipeline(assembled.toolPipeline, skillController),
      // Plugins wrap the model stream only when one registered a handler.
      ...(hooks.count(llmRequestHook) === 0
        ? {}
        : {
            llmMiddleware: (call, next) =>
              hooks.runWrap(llmRequestHook, call, async (wrapped) => next(wrapped)),
          }),
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      ...(options.context === undefined ? {} : { context: options.context }),
      instructions: async (context) => {
        // The record comes first and a failure fails the turn, so no plugin text
        // reaches a model without being on record.
        await promptAudit.record(context);
        const base = await baseInstructions(context);
        const prepared = await skillController.prepare(context);
        // Plugins (user Hooks among them) may add text for this turn only.
        const turnContext =
          hooks.count(turnContextHook) === 0
            ? []
            : await hooks
                .runWrap(
                  turnContextHook,
                  { sessionId: context.sessionId, turnId: context.turnId },
                  () => Promise.resolve<readonly string[]>([]),
                )
                .catch((): readonly string[] => []);
        const sections = [base, prepared.text, ...turnContext];
        const delegation = await agentList(context);
        if (delegation !== undefined) sections.push(delegation);
        const bound = boundAgentPrompt(context.toolAuthority);
        if (context.agent !== undefined && bound?.id !== context.agent.id)
          throw new AgentRunError('agent-invalid-input', `Agent "${context.agent.id}" 不可用`);
        // After every other section, so an Agent can add guidance but never replace
        // the permission, tool and project sections above it.
        if (bound !== undefined && bound.prompt.trim() !== '')
          sections.push(`自定义 Agent「${bound.displayName}」的附加说明：\n${bound.prompt.trim()}`);
        return sections.join('\n\n');
      },
    });
    let disposal: Promise<void> | undefined;
    return {
      id,
      explicitRetainedStart: true,
      runner: {
        run(request, scope) {
          if (scope?.admitRetainedStart !== undefined && request.toolAuthority !== undefined)
            retainedStarts.set(request.toolAuthority, scope.admitRetainedStart);
          if (
            scope === undefined ||
            request.executionIdentity === undefined ||
            request.toolAuthority !== undefined
          ) {
            return runner.run(request);
          }
          const start = (agent?: ResolvedAgent): AsyncIterable<AgentRuntimeEvent> => {
            const token = createAgentToolAuthority({
              identity: { ...request.executionIdentity!, sessionId: request.sessionId },
              registry: toolRegistry,
              ownerOf: assembled.toolOwner,
              rootOnlyTool: (definition) =>
                options.memory?.rootOnlyTool(definition) === true ||
                options.retrieval?.rootOnlyTool(definition) === true,
              ...(agent === undefined
                ? {}
                : { allowTool: agent.allowTool, agentName: agent.definition.displayName }),
              ...(request.delegation === 'off' ? { delegation: 'off' as const } : {}),
            });
            if (agent !== undefined) bindAgentPrompt(token, taskAgentOf(agent));
            authorityScopes.set(token, scope);
            return runner.run({ ...request, toolAuthority: token });
          };
          const requested = request.agent;
          if (requested === undefined) return start();
          return (async function* (): AsyncGenerator<AgentRuntimeEvent> {
            const agent = await options.agents?.resolve(request.sessionId, undefined, requested.id);
            if (agent === undefined)
              throw new AgentRunError('agent-invalid-input', `Agent "${requested.id}" 不可用`);
            if (requested.digest !== undefined && requested.digest !== agent.ref.digest)
              throw new AgentRunError(
                'agent-invalid-input',
                `Agent "${requested.id}" 的定义已变更，请重新发送`,
              );
            yield* start(agent);
          })();
        },
      },
      resources: {
        ...assembled,
        toolRegistry,
        pluginProviderRegistry,
        providerRegistry,
        skillCatalog,
        skillController,
      },
      dispose() {
        skillController.closeSync();
        disposal ??= (async () => {
          await skillController.drain();
          await assembled.kernel.dispose();
        })();
        return disposal;
      },
    };
  } catch (error: unknown) {
    skillController.closeSync();
    await skillController.drain().catch(() => undefined);
    await assembled.kernel.dispose().catch(() => undefined);
    throw error;
  }
}

/** Publishes a complete candidate synchronously. A rejected candidate remains caller-owned. */
export function commitServerGeneration(
  runtime: Runtime,
  candidate: ServerGeneration,
  options?: { immediate?: boolean },
): GenerationCommit {
  return serverHostOf(runtime).commit(candidate, options);
}

/** Publishes a complete candidate and awaits its immediately available retirement. */
export async function replaceServerGeneration(
  runtime: Runtime,
  candidate: ServerGeneration,
  options?: { immediate?: boolean },
): Promise<void> {
  await serverHostOf(runtime).publish(candidate, options);
}

/** Current generation metadata for host orchestration and catalogs. */
export function getServerGeneration(runtime: Runtime): ServerGeneration | undefined {
  return serverHostOf(runtime).controller()?.current();
}

export type { ServerGeneration, ServerGenerationResources } from './server-host.js';

/** Gets the Session Store owned by a running Server Runtime. */
export function getServerSessionStore(runtime: Runtime): SessionEventStore {
  return runtime.get(serverHostOf(runtime).sessionStoreService);
}

/**
 * Disposes every plugin the Server registered, last registered first, along
 * with the kernels its Agent Runners assembled. Call it before stopping the Runtime.
 */
export async function disposeServerPlugins(runtime: Runtime): Promise<void> {
  await serverHostOf(runtime).dispose();
}

/**
 * Lists the plugins loaded for the most recently created Agent Runner, empty
 * until one exists. This is what `GET /plugins` serves.
 */
export function listServerPlugins(runtime: Runtime): readonly PluginListItem[] {
  return serverHostOf(runtime).plugins();
}

/**
 * Lists the slash commands plugins contributed to the most recently created
 * Agent Runner, empty until one exists. This is what `GET /commands` serves.
 */
export function listServerCommands(runtime: Runtime): readonly CommandListItem[] {
  return serverHostOf(runtime).commands();
}
