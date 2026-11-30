import {
  createServerRetrievalComposition,
  type ServerRetrievalComposition,
  type ServerRetrievalCompositionOptions,
} from './retrieval-composition.js';
import {
  createServerMemoryComposition,
  resolveMemoryBudgets,
  type ServerMemoryComposition,
  type ServerMemoryCompositionOptions,
  type ServerMemoryResource,
} from './memory-composition.js';
import { freezeExecutionInput } from './agent-execution-input.js';
import { createAgentCatalog } from './agent-catalog.js';
import { createSqliteAgentStore } from './agent-store.js';
import { createReadMcpResourceTool } from '@weave/plugin-builtins';
import { buildMcpPromptCommands } from './command-catalog.js';
import { createMcpResourceBridge } from './mcp-resource-bridge.js';
import { createFileContextCapture, createWorkspaceContextCapture } from './agent-file-context.js';
import {
  createAgentExecutionService,
  AgentExecutionError,
  createAgentTaskService,
  createAgentTaskObserver,
  createAgentTaskTools,
  createContextCompactor,
  cachedLoginShellEnvironment,
  defaultCommandShell,
  getBoundTaskExecutionPort,
  type AgentExecutionService,
  type AgentTaskService,
  type AgentTaskObserver,
} from '@weave/runtime';
import { createAgentTaskHost } from './agent-task-composition.js';
import { cleanTaskWorktrees, createTaskWorktreeManager } from './task-worktrees.js';
import { createTaskChangesService } from './task-changes.js';
import { createTaskChangesTools } from './task-changes-tools.js';
import { createPanelService } from './plugin-panel-service.js';
import type { PanelService } from './plugin-panel-types.js';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { ExplicitLocalAuthorityError } from '@weave/plugin-host';
import {
  createSessionProjectionCache,
  createSqliteSessionEventStore,
  type SessionEventStore,
} from '@weave/session';
import { createExecutionHistoryService } from './execution-history.js';
import { createSessionSearchService } from './session-search.js';
import type { WeavePlugin } from '@weave/plugin';
import { createSqliteProjectStore, type ProjectStore } from '@weave/workspace';
import { z } from 'zod';
import { resolveSkillsDirectory } from './skill-path.js';
import { createStorageConfig } from './storage-api.js';
import { createSkillCatalogService } from './skill-catalog.js';
import { createApp, type AppOptions } from './app.js';
import { createAgentTaskWorkspaceBindings } from './agent-task-workspace.js';
import {
  createProjectFolderAuthority,
  type ProjectFolderAuthority,
} from './project-folder-authority.js';
import { createSessionService } from './session-service.js';
import type { SessionCompactionService } from './session-compact-api.js';
import { createWorkspaceRootResolver } from './workspace-root.js';
import { createServerLlmProviders } from './llm-providers.js';
import { serverHostVersion } from './host-version.js';
import {
  createPluginMarketplaceManager,
  type PluginMarketplaceManager,
} from './plugin-marketplace-manager.js';
import {
  createServerExtensionCoordinator,
  type ClosablePluginTrustStore,
  type ServerLocalPluginHost,
} from './local-plugin-host.js';
import type { ExtensionCoordinator } from './extension-coordinator.js';
import { assertManualPluginIdSync } from './local-extension-source.js';
import { createSqlitePluginHookConfirmationStore } from './plugin-hook-confirmation-store.js';
import { submitPromptToHooks } from './prompt-submit.js';
import { createSqliteUserHookStore } from './user-hook-store.js';
import type { ManagedPluginInstaller } from './managed-plugin-installer.js';
import { createManagedPluginUpdater } from './managed-plugin-updater.js';
import {
  acquireManagedPluginStartup,
  resolvePluginStartupOptions,
  type ManagedPluginStoreOptions,
} from './managed-plugin-startup.js';
import type { OwnedPluginArtifactStore } from './owned-plugin-artifact-store.js';
import type { PluginAuthorityDatabase } from './plugin-authority-types.js';
import type { PluginStoreOwnershipError } from './plugin-store-ownership-types.js';
import { createServerShutdown } from './server-shutdown.js';
import { createSqliteMcpAuthorityStore, type McpAuthorityStore } from './mcp-authority-store.js';
import type { connectMcp } from '@weave/mcp-client';
import type { ServerMcpManager } from './mcp-management-types.js';
import type { ProviderSecretCodec } from './provider-secret-codec.js';
import {
  formatAccessUrl,
  readHostSetting,
  resolveListenConfig,
  trustedHostFor,
} from './listen-config.js';
import {
  createProviderSettingsManager,
  type ProviderSettingsManager,
} from './provider-settings-manager.js';
import {
  createSqliteProviderSettingsStore,
  type ProviderSettingsStore,
} from './provider-settings-store.js';
import {
  approvalBrokerService,
  createServerAgentRunner,
  createServerRuntime,
  disposeServerPlugins,
  getServerSessionStore,
  listServerCommands,
  listServerPlugins,
  registerServerPlugins,
  taskAgentOf,
  type ServerAgentRunnerOptions,
  type ServerAgentSource,
} from './runtime.js';

const portSchema = z.coerce.number().int().min(0).max(65535);
const persistenceOptionsSchema = z.object({
  dataDirectory: z.string().min(1).optional(),
  databaseFile: z.string().min(1).optional(),
});
const studioOriginSchema = z
  .string()
  .url()
  .transform((value) => new URL(value).origin)
  .optional();
const defaultPort = 4317;
const agentMaxStepsSchema = z.coerce.number().int().min(1).max(1000);

/**
 * Reads `WEAVE_AGENT_MAX_STEPS`, the model steps allowed per Agent turn.
 *
 * Returns `undefined` when unset so the Runtime default applies; an invalid
 * value stops startup instead of being ignored.
 */
export function parseAgentMaxSteps(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const parsed = agentMaxStepsSchema.safeParse(value.trim());
  if (!parsed.success) {
    throw new Error('WEAVE_AGENT_MAX_STEPS must be an integer between 1 and 1000');
  }
  return parsed.data;
}

export interface StartServerOptions {
  readonly memory?: ServerMemoryCompositionOptions['budgets'];
  readonly embeddingFetch?: typeof globalThis.fetch;
  readonly retrievalIndexFactory?: ServerRetrievalCompositionOptions['indexFactory'];
  readonly memoryStoreFactory?: ServerMemoryCompositionOptions['storeFactory'];
  readonly databaseFile?: string;
  readonly dataDirectory?: string;
  readonly skillsDirectory?: string | false;
  readonly studioOrigin?: string;
  /** Studio `vite build` output directory; served on paths no API route handles. */
  readonly studioDirectory?: string;
  /** Listen address; defaults to `127.0.0.1`. Non-loopback addresses require an access token. */
  readonly host?: string;
  /** Access token for non-loopback listeners; defaults to `WEAVE_ACCESS_TOKEN` or a random token. */
  readonly accessToken?: string;
  /** Receives the access URL (with token) for non-loopback listeners. Defaults to `console.info`. */
  readonly announce?: (line: string) => void;
  readonly environment?: NodeJS.ProcessEnv;
  readonly fetch?: typeof globalThis.fetch;
  readonly providerSettingsStore?: ProviderSettingsStore;
  readonly providerSecretCodec?: ProviderSecretCodec;
  readonly projectStore?: ProjectStore;
  readonly sessionStoreFactory?: () => SessionEventStore | Promise<SessionEventStore>;
  readonly plugins?: readonly WeavePlugin[];
  /** `false` disables the local ESM source while preserving managed ID reservations. */
  readonly pluginsDirectory?: string | false;
  readonly managedPluginStore?: ManagedPluginStoreOptions;
  /** Operator-owned discovery snapshot; false ignores environment configuration. */
  readonly pluginMarketplaceCatalogFile?: string | false;
  /** Anonymous index transport override; independent of model provider fetch. */
  readonly pluginMarketplaceFetch?: typeof globalThis.fetch;
  /** Optional trust persistence override, owned by the Server once accepted. */
  readonly pluginTrustStore?: ClosablePluginTrustStore;
  /** MCP persistence remains enabled independently of ESM discovery and is Server-owned. */
  readonly mcpAuthorityStore?: McpAuthorityStore;
  /** Optional transport seam for embedded Servers and integration tests. */
  readonly mcpConnect?: typeof connectMcp;
}

/**
 * Starts the local HTTP control plane and its Runtime.
 *
 * The function resolves only after the TCP server is listening. If startup
 * fails, the Server attempts to close acquired resources. Successful cleanup
 * preserves the original error. An AggregateError includes the original error
 * first, followed by any cleanup failures.
 *
 * @param portInput Port number or string value validated by the server boundary.
 * @param options Persistence configuration and optional test Store overrides.
 * @returns Server handles and a coordinated stop function.
 */
export async function startServer(
  portInput: string | number = process.env.PORT ?? defaultPort,
  options: StartServerOptions = {},
) {
  const port = portSchema.parse(portInput);
  persistenceOptionsSchema.parse(options);
  const studioOrigin = studioOriginSchema.parse(options.studioOrigin);
  const listen = resolveListenConfig({
    host: options.host,
    accessToken: options.accessToken,
    environment: options.environment ?? process.env,
  });
  const maxSteps = parseAgentMaxSteps((options.environment ?? process.env).WEAVE_AGENT_MAX_STEPS);
  const pluginStartup = resolvePluginStartupOptions(options);
  const { databaseFile, pluginsDirectory } = pluginStartup;
  await mkdir(dirname(databaseFile), { recursive: true });
  const providerSettings = createServerLlmProviders({
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  const sessionStoreFactory =
    options.sessionStoreFactory ??
    (() => createSqliteSessionEventStore({ filename: databaseFile }));
  const runtime = createServerRuntime({ sessionStoreFactory, providerSettings });
  let providerSettingsStore: ProviderSettingsStore | undefined;
  let projectStore: ProjectStore | undefined;
  let projectFolderAuthority: ProjectFolderAuthority | undefined;
  let manualTrustStore: ClosablePluginTrustStore | undefined;
  let authority: PluginAuthorityDatabase | undefined;
  let owned: OwnedPluginArtifactStore | undefined;
  let ownershipLoss: PluginStoreOwnershipError | undefined;
  let ownershipReceiverFailure: AggregateError | undefined;
  let receiveOwnershipLoss: ((error: PluginStoreOwnershipError) => void) | undefined;
  let mcpAuthorityStore: McpAuthorityStore | undefined;
  const mcpResources = createMcpResourceBridge();
  let mcpManager: ServerMcpManager | undefined;
  let pluginHost: ServerLocalPluginHost | undefined;
  let coordinator: ExtensionCoordinator | undefined;
  let panelService: PanelService | undefined;
  let installer: ManagedPluginInstaller | undefined;
  let pluginMarketplaceManager: PluginMarketplaceManager | undefined;
  let server: ServerType | undefined;
  let agentExecutionService: AgentExecutionService | undefined;
  let agentTaskService: AgentTaskService | undefined;
  let agentTaskObserver: AgentTaskObserver | undefined;
  let memory: ServerMemoryComposition | undefined;
  let memoryResource: ServerMemoryResource | undefined;
  let retrieval: ServerRetrievalComposition | undefined;
  let retrievalResource: ServerMemoryResource | undefined;
  const shutdown = createServerShutdown({
    resources: () => ({
      server,
      coordinator,
      panelService,
      authority,
      owned,
      installer,
      pluginMarketplaceManager,
      agentExecutionService,
      agentTaskService,
      memory: memoryResource,
      retrieval: retrievalResource,
    }),
    disposeHost: () => {
      agentTaskObserver?.close();
      return disposeServerPlugins(runtime);
    },
    stopRuntime: () => runtime.stop(),
    closeProjectStore: async () => {
      projectFolderAuthority?.closeSync();
      await projectStore?.close();
    },
    closeProviderSettingsStore: () => providerSettingsStore?.close(),
    closeManualTrustStore: () => manualTrustStore?.close(),
    closeMcpAuthorityStore: () => mcpAuthorityStore?.close(),
  });
  const onSignal = (): void => {
    void stop().catch(() => undefined);
  };
  const stop = (): Promise<void> => {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    return shutdown.stop();
  };

  function assertStartupOwnership(): void {
    if (ownershipLoss !== undefined) throw ownershipLoss;
    owned?.assertHeldSync();
  }

  try {
    mcpAuthorityStore =
      options.mcpAuthorityStore ?? createSqliteMcpAuthorityStore({ filename: databaseFile });
    providerSettingsStore =
      options.providerSettingsStore ??
      (options.providerSecretCodec === undefined
        ? undefined
        : createSqliteProviderSettingsStore({ filename: databaseFile }));
    const projects = options.projectStore ?? createSqliteProjectStore({ filename: databaseFile });
    projectStore = projects;
    projectFolderAuthority = createProjectFolderAuthority(projects);
    const resolveWorkspaceRoot = createWorkspaceRootResolver(projects);
    const taskWorktrees = createTaskWorktreeManager({
      directory: join(dirname(databaseFile), 'worktrees'),
    });
    const agentTaskWorkspace = createAgentTaskWorkspaceBindings(
      projectFolderAuthority,
      resolveWorkspaceRoot,
    );
    const providerSettingsManager: ProviderSettingsManager | undefined =
      providerSettingsStore === undefined || options.providerSecretCodec === undefined
        ? undefined
        : createProviderSettingsManager({
            store: providerSettingsStore,
            registry: runtime.serverHost.hostProviderRegistry,
            catalog: () => runtime.serverHost.providerRegistry,
            reserveProvider: (id) => runtime.serverHost.reserveProvider(id),
            claimProvider: (id) => runtime.serverHost.claimProvider(id),
            releaseProviderClaim: (id) => runtime.serverHost.releaseProviderClaim(id),
            secretCodec: options.providerSecretCodec,
            initialDefaultProvider: providerSettings.defaultProvider,
          });
    if (providerSettingsManager !== undefined) {
      await providerSettingsManager.refresh();
    }
    await runtime.start();
    await registerServerPlugins(runtime, options.plugins);
    const sessionStore = getServerSessionStore(runtime);
    const memoryBudgets = resolveMemoryBudgets(options.memory);
    memory = await createServerMemoryComposition({
      registerResource(resource) {
        memoryResource = resource;
      },
      databaseFile,
      projectStore: projects,
      sessionStore,
      budgets: memoryBudgets,
      beforeMemoryCommit: (change) => retrieval?.service.beforeMemoryCommit(change),
      ...(options.memoryStoreFactory === undefined
        ? {}
        : { storeFactory: options.memoryStoreFactory }),
    });
    retrieval = await createServerRetrievalComposition({
      databaseFile,
      projectFolders: projectFolderAuthority,
      agentTaskWorkspace,
      memory,
      registerResource(resource) {
        retrievalResource = resource;
      },
      environment: options.environment ?? process.env,
      ...(options.embeddingFetch ? { embeddingFetch: options.embeddingFetch } : {}),
      ...(options.retrievalIndexFactory ? { indexFactory: options.retrievalIndexFactory } : {}),
    });
    const projectionCache = createSessionProjectionCache(sessionStore);
    // Lifecycle changes and manual compaction share the execution service's Session gate.
    const withSessionIdle = <T>(sessionId: string, operation: () => Promise<T>): Promise<T> =>
      agentTaskService === undefined
        ? agentExecutionService === undefined
          ? operation()
          : agentExecutionService.withSessionIdle(sessionId, operation)
        : agentTaskService.withTaskSessionsIdle(sessionId, () =>
            agentExecutionService!.withSessionIdle(sessionId, operation),
          );
    const sessionService = createSessionService({
      projectStore: projects,
      sessionStore,
      projectionCache,
      withMemoryMembershipMutation: memory.scopes.withMemoryMembershipMutation,
      withSessionIdle,
      onDeleted: (sessionId) => taskWorktrees.removeForRootSession(sessionId),
    });
    const contextCompactor = createContextCompactor({
      llmRegistry: runtime.serverHost.providerRegistry,
      sessionStore,
    });
    const sessionCompaction: SessionCompactionService = {
      compact: (input) =>
        withSessionIdle(input.sessionId, () =>
          contextCompactor.compact({
            sessionId: input.sessionId,
            provider: input.provider,
            model: input.model,
            trigger: 'manual',
            hasCurrentTurn: false,
            ...(input.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: input.reasoningEffort }),
            signal: input.signal,
          }),
        ),
    };
    const taskTools = createAgentTaskTools({
      service: {
        spawn: (input, context) => agentTaskService!.spawn(input, context),
        requestCancel: (...args) => agentTaskService!.requestCancel(...args),
      },
      observer: {
        status: (...args) => agentTaskObserver!.status(...args),
        wait: (...args) => agentTaskObserver!.wait(...args),
      },
      worktrees: {
        async summarize(rootSessionId, taskId) {
          const worktree = (await taskWorktrees.list()).find(
            ({ meta }) => meta.taskId === taskId && meta.rootSessionId === rootSessionId,
          );
          if (worktree === undefined) return undefined;
          return taskWorktrees.changes(worktree);
        },
      },
    });
    for (const tool of Object.values(taskTools)) runtime.serverHost.hostTools().register(tool);
    const taskChangesService = createTaskChangesService({
      manager: taskWorktrees,
      projectStore: projects,
      taskSettled: (rootSessionId, taskId) => {
        const task = agentTaskService
          ?.snapshot(rootSessionId)
          .find((candidate) => candidate.taskId === taskId);
        return task === undefined
          ? undefined
          : ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status);
      },
    });
    const taskChangesTools = createTaskChangesTools({ service: taskChangesService, sessionStore });
    runtime.serverHost.hostTools().register(taskChangesTools.apply);
    runtime.serverHost.hostTools().register(taskChangesTools.discard);
    runtime.serverHost.hostTools().register(createReadMcpResourceTool(mcpResources.port));
    const userHookStore = createSqliteUserHookStore({ filename: databaseFile });
    const agentStore = createSqliteAgentStore({ filename: databaseFile });
    const agentCatalog = createAgentCatalog({ store: agentStore });
    const agentSource: ServerAgentSource = {
      async list(sessionId, toolAuthority) {
        const folder = await agentTaskWorkspace.resolveRoot(sessionId, toolAuthority);
        return (await agentCatalog.list(folder)).agents;
      },
      async resolve(sessionId, toolAuthority, id) {
        const folder = await agentTaskWorkspace.resolveRoot(sessionId, toolAuthority);
        return agentCatalog.resolve(folder, id);
      },
    };
    const runnerOptions = Object.freeze({
      agents: agentSource,
      hostVersion: serverHostVersion,
      userHooks: { source: userHookStore },
      skillsDirectory: resolveSkillsDirectory({ ...options, databaseFile }),
      agentTaskWorkspace,
      memory,
      retrieval,
      toolResultMaxBytes: memoryBudgets.maxBytes,
      context: { maxToolResultTokens: memoryBudgets.maxToolResultTokens },
      ...(maxSteps === undefined ? {} : { maxSteps }),
    }) satisfies ServerAgentRunnerOptions;
    await createServerAgentRunner(runtime, runnerOptions);
    const baseline = runtime.serverHost.controller()!.current();
    pluginMarketplaceManager = await createPluginMarketplaceManager({
      settingsFile: `${databaseFile}.plugin-marketplace-sources.json`,
      legacySettingsFile: `${databaseFile}.plugin-marketplace-sources.jsonl`,
      operatorCatalogFile:
        options.pluginMarketplaceCatalogFile ??
        (options.environment ?? process.env).WEAVE_PLUGIN_MARKETPLACE_CATALOG,
      reservedIds: baseline.resources.plugins.map(({ id }) => id),
      ...(options.pluginMarketplaceFetch === undefined
        ? {}
        : { fetch: options.pluginMarketplaceFetch }),
    });
    const startup = await acquireManagedPluginStartup(pluginStartup, {
      baselinePluginIds: baseline.resources.plugins.map(({ id }) => id),
      registerAuthority(value) {
        authority = value;
        return undefined;
      },
      registerManualTrustStore(value) {
        manualTrustStore = value;
        return undefined;
      },
      registerOwnedStore(value) {
        owned = value;
        return undefined;
      },
      onOwnershipLost(error) {
        if (ownershipLoss === undefined) {
          ownershipLoss = error;
          receiveOwnershipLoss?.(error);
        }
        return undefined;
      },
    });
    const { localTrust } = startup;
    const hookConfirmations = createSqlitePluginHookConfirmationStore({ filename: databaseFile });
    const extensions = createServerExtensionCoordinator(runtime, {
      runnerOptions,
      hookConfirmations,
      ...(startup.owned === undefined ? {} : { installerStore: startup.owned }),
      managed: {
        initialAuthority: startup.snapshot,
        readAuthoritySync: startup.authority.snapshotSync,
        ...(startup.owned === undefined
          ? {}
          : { executionStore: startup.owned, selectionAuthority: startup.authority }),
        ...(localTrust?.kind === 'override'
          ? { readLocalTrustEventsSync: localTrust.readTrustEventsSync }
          : {}),
      },
      mcp: {
        store: mcpAuthorityStore,
        readHostVariable: (name) => (options.environment ?? process.env)[name],
        ...(options.mcpConnect === undefined ? {} : { connect: options.mcpConnect }),
        onResourceReader: mcpResources.bind,
        onPromptApi: mcpResources.bindPrompts,
      },
      ...(pluginsDirectory === false || localTrust === undefined
        ? {}
        : {
            local: {
              directory: pluginsDirectory,
              trustStore: localTrust.store,
              ...(startup.owned === undefined ? {} : { dispose: stop }),
            },
          }),
    });
    coordinator = extensions.coordinator;
    installer = extensions.installer;
    const managed = extensions.managed!;
    receiveOwnershipLoss = (error) => {
      managed.onOwnershipLostSync(error);
      const marker: unknown = managed.managedAuthority.ownershipLossSignal.reason;
      if (marker instanceof ExplicitLocalAuthorityError && marker.cause instanceof AggregateError) {
        ownershipReceiverFailure = marker.cause;
      }
    };
    if (ownershipLoss !== undefined) receiveOwnershipLoss(ownershipLoss);
    managed.adoptInitialAuthoritySync();
    assertStartupOwnership();
    pluginHost = extensions.pluginHost;
    mcpManager = extensions.mcpManager;
    await coordinator.reload();
    // Startup sweep: removes retired and orphaned managed artifacts left by earlier versions.
    installer?.requestReclaim();
    panelService = createPanelService({
      host: runtime.serverHost,
      authority: coordinator,
      sessionStore: runtime.get(runtime.serverHost.sessionStoreService),
    });
    assertStartupOwnership();

    agentExecutionService = createAgentExecutionService({
      runner: coordinator.runner,
      sessionStore,
      captureFiles: createFileContextCapture(projects),
      captureContexts: createWorkspaceContextCapture(projects, mcpResources.reader),
      resolveInput: async (sessionId, input) => {
        await submitPromptToHooks(runtime, sessionId, input);
        const frozen = freezeExecutionInput(
          input,
          runtime.serverHost.providerRegistry.getDescriptor(input.provider),
        );
        if (input.agent === undefined) return frozen;
        // The accepted request names the exact definition (digest) this execution will run.
        const agent = await agentSource.resolve(sessionId, undefined, input.agent.id);
        if (agent === undefined)
          throw new AgentExecutionError(
            'execution-invalid-input',
            `Agent "${input.agent.id}" 不存在`,
          );
        return { ...frozen, agent: agent.ref };
      },
      admit: async (sessionId) => {
        await sessionService.assertRunnable(sessionId);
        const allProjects = await projects.listProjects();
        for (const project of allProjects) {
          if (
            (await projects.listSessionRefs(project.id)).some((ref) => ref.sessionId === sessionId)
          )
            return;
        }
        throw new Error('Execution Session is no longer attached to a Project');
      },
    });
    agentTaskService = createAgentTaskService({
      sessionStore,
      resolveAgent: async (id, context) => {
        const agent = await agentSource.resolve(context.sessionId!, context.toolAuthority, id);
        return agent === undefined ? undefined : taskAgentOf(agent);
      },
      execution: getBoundTaskExecutionPort(agentExecutionService),
      host: createAgentTaskHost({
        sessionStore,
        projectStore: projects,
        projectFolders: projectFolderAuthority,
        workspace: agentTaskWorkspace,
        withMemoryMembershipMutation: memory.scopes.withMemoryMembershipMutation,
        worktrees: taskWorktrees,
      }),
    });
    agentTaskObserver = createAgentTaskObserver({
      service: agentTaskService,
      approvalBroker: runtime.get(approvalBrokerService),
    });
    const knownSessionIds = new Set<string>();
    for (const project of await projects.listProjects()) {
      for (const ref of await projects.listSessionRefs(project.id))
        knownSessionIds.add(ref.sessionId);
    }
    await agentTaskService.recover([...knownSessionIds], (sessionIds) =>
      agentExecutionService!.recover(sessionIds),
    );
    await cleanTaskWorktrees(taskWorktrees, sessionStore).catch(() => undefined);

    let resolveListening!: () => void;
    let rejectListening!: (error: unknown) => void;
    const listening = new Promise<void>((resolve, reject) => {
      resolveListening = resolve;
      rejectListening = reject;
    });
    const appOptions = {
      agentStore,
      agentCatalog,
      agentTools: () =>
        (runtime.serverHost.controller()?.current().resources.toolRegistry.list() ?? []).map(
          (tool) => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly === true,
          }),
        ),
      approvalBrokerService,
      panelService,
      agentExecutionService,
      agentTaskService,
      agentTaskObserver,
      taskChangesService,
      projectStore: projects,
      projectFolderAuthority,
      storage: await createStorageConfig({
        databaseFile,
        pluginsDirectory,
        skillsDirectory: resolveSkillsDirectory({ ...options, databaseFile }),
      }),
      sessionService,
      sessionCompaction,
      executionHistoryService: createExecutionHistoryService({
        projectStore: projects,
        sessionStore,
        projectionCache,
      }),
      sessionSearchService: createSessionSearchService({
        projectStore: projects,
        sessionStore,
        projectionCache,
      }),
      memoryService: memory.service,
      retrievalService: retrieval.service,
      retrievalEmbedding: retrieval.embedding,
      skillCatalogService: createSkillCatalogService({
        current: () => runtime.serverHost.controller()?.current(),
      }),
      providerRegistry: runtime.serverHost.providerRegistry,
      defaultProvider: providerSettings.defaultProvider,
      providerSettingsManager,
      canManageProviders: providerSettingsManager !== undefined,
      userHookStore,
      userHookEnvironment: () => cachedLoginShellEnvironment(defaultCommandShell()),
      pluginCatalog: () => listServerPlugins(runtime),
      pluginMarketplaceManager,
      hookConfirmations,
      generationSnapshot: coordinator.generationSnapshot,
      commandCatalog: () => {
        const base = listServerCommands(runtime);
        const reserved = new Set(
          base.filter((item) => item.source === 'builtin').map((item) => item.name),
        );
        return [...base, ...buildMcpPromptCommands(mcpResources.prompts.list(), reserved)];
      },
      mcpPrompts: mcpResources.prompts,
      ...(pluginHost === undefined ? {} : { pluginManager: pluginHost }),
      ...(installer === undefined
        ? {}
        : {
            managedPluginInstaller: installer,
            managedPluginUpdater: createManagedPluginUpdater({
              installer,
              marketplace: pluginMarketplaceManager && {
                catalogs: () =>
                  pluginMarketplaceManager!
                    .listSources()
                    .sources.filter(({ status }) => status === 'ready')
                    .map(({ id }) => pluginMarketplaceManager!.catalog(id).catalog),
              },
            }),
          }),
      assertManualPluginIdSync: (id) =>
        assertManualPluginIdSync(startup.authority.snapshotSync, id),
      ...(mcpManager === undefined ? {} : { mcpManager }),
      ...(studioOrigin === undefined ? {} : { studioOrigin }),
      ...(options.studioDirectory === undefined
        ? {}
        : { studioDirectory: options.studioDirectory }),
    } satisfies AppOptions;
    // The trusted `Host` includes the bound port, which is only known once
    // listening; no request can arrive before the callback installs the app.
    let handle: ReturnType<typeof createApp>['fetch'] | undefined;
    const createdServer = serve(
      {
        fetch: (request, env) =>
          handle === undefined
            ? new Response('Server is starting', { status: 503 })
            : handle(request, env),
        hostname: listen.host,
        port,
      },
      (info) => {
        try {
          const trustedHost = trustedHostFor(listen, info.port);
          handle = createApp(runtime, {
            ...appOptions,
            ...(trustedHost === undefined || listen.accessToken === undefined
              ? {}
              : { trustedHost, accessToken: listen.accessToken }),
          }).fetch;
          resolveListening();
        } catch (error) {
          rejectListening(error);
        }
      },
    );
    server = createdServer;
    const onError = (error: unknown): void => {
      rejectListening(error);
    };
    createdServer.once('error', onError);

    await listening;
    createdServer.off('error', onError);
    // Backfill the derived search index in the background; startup never waits for it.
    setTimeout(() => {
      void sessionStore.searchIndex?.catchUp().catch(() => undefined);
    }, 0);
    const address = createdServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected the server to have a TCP address after listening');
    }

    const accessUrl = formatAccessUrl(listen, address.port);
    if (accessUrl !== undefined) {
      (options.announce ?? console.info)(`Weave Studio (LAN): ${accessUrl}`);
    }

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    return {
      port: address.port,
      host: listen.host,
      accessToken: listen.accessToken,
      accessUrl,
      runtime,
      pluginHost,
      mcpManager,
      memory,
      retrieval,
      server: createdServer,
      stop,
    };
  } catch (error) {
    return shutdown.failStartup(ownershipReceiverFailure ?? ownershipLoss ?? error);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const host = readHostSetting(process.argv.slice(2), process.env);
  const studioDirectory = process.env.WEAVE_STUDIO_DIRECTORY;
  await startServer(undefined, {
    ...(host === undefined ? {} : { host }),
    ...(studioDirectory === undefined ? {} : { studioDirectory }),
  });
}
