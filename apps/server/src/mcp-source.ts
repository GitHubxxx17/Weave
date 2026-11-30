import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { connectMcp, connectMcpHttp, McpClientError, type McpConnection } from '@weave/mcp-client';
import type { McpPromptResult, McpResourceContent } from '@weave/mcp-client';
import { createMcpPlugin } from '@weave/plugin-builtins';
import {
  McpAuthorityError,
  validateMcpAuthorityLog,
  type McpAuthorityCommand,
  type McpAuthorityLog,
  type McpAuthorityMutation,
  type McpAuthorityRecord,
  type McpAuthorityStore,
} from './mcp-authority-store.js';
import {
  computeMcpContentDigest,
  mcpConfigDigestV2,
  normalizeMcpServerConfig,
  recheckMcpLaunchPaths,
  resolveMcpEnvironment,
  resolveMcpHeaders,
  type McpServerConfig,
} from './mcp-environment.js';
import { extensionPublicationIssue, type ExtensionCoordinator } from './extension-coordinator.js';
import { ExtensionPreparationError } from './extension-types.js';
import type {
  ExtensionAuthorityObserver,
  ExtensionIdentity,
  ExtensionSourceFactory,
  ExtensionSourceSnapshot,
  PreparedExtensionItem,
  PreparedExtensionSource,
} from './extension-types.js';
import { matchesResourceTemplate } from './mcp-resource-uri.js';
import type {
  McpManagementSnapshot,
  McpMutationResult,
  McpServerRecord,
  ServerMcpManager,
} from './mcp-management-types.js';

const sourceId = 'mcp';

/** Safe reasons a resource read is refused; messages never include URLs or secrets. */
export class McpResourceError extends Error {
  constructor(
    readonly code: 'mcp-resource-unavailable' | 'mcp-resource-not-listed' | 'mcp-resource-failed',
  ) {
    super(
      code === 'mcp-resource-unavailable'
        ? 'The MCP service is not trusted and connected.'
        : code === 'mcp-resource-not-listed'
          ? 'The resource is not listed by the MCP service.'
          : 'The MCP resource could not be read.',
    );
    this.name = 'McpResourceError';
  }
}

export class McpPromptError extends Error {
  constructor(
    readonly code:
      | 'mcp-prompt-unavailable'
      | 'mcp-prompt-not-listed'
      | 'mcp-prompt-invalid-arguments'
      | 'mcp-prompt-failed',
  ) {
    super(
      code === 'mcp-prompt-unavailable'
        ? 'The MCP service is not trusted and connected.'
        : code === 'mcp-prompt-not-listed'
          ? 'The prompt is not listed by the MCP service.'
          : code === 'mcp-prompt-invalid-arguments'
            ? 'The prompt arguments do not match the declared arguments.'
            : 'The MCP prompt could not be read.',
    );
    this.name = 'McpPromptError';
  }
}

export interface McpPromptEntry {
  readonly serverId: string;
  readonly serverLabel: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments: readonly {
    readonly name: string;
    readonly description?: string;
    readonly required?: true;
  }[];
}

export interface McpPromptOutcome {
  readonly serverLabel: string;
  readonly description?: string;
  readonly messages: McpPromptResult['messages'];
}

export interface McpPromptApi {
  list(): readonly McpPromptEntry[];
  get(
    serverId: string,
    name: string,
    args: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<McpPromptOutcome>;
}

export interface McpResourceReadout {
  readonly serverLabel: string;
  readonly name?: string;
  readonly mimeType?: string;
  readonly contents: readonly McpResourceContent[];
  readonly redactValues: readonly string[];
}
const capacity = 32;
const emptyLog: McpAuthorityLog = {
  sequence: 0,
  events: Object.freeze([]),
  records: Object.freeze([]),
};
const unavailable = {
  code: 'mcp-connect-failed',
  message: 'The MCP service could not be initialized.',
};
const contentChangedIssue = {
  code: 'mcp-content-changed',
  message: '内容已变更，需要重新信任。',
};
const outdatedPolicyIssue = {
  code: 'mcp-policy-outdated',
  message: '该信任记录使用旧版摘要（未绑定程序内容），需要重新保存配置并重新信任。',
};
const cleanupIssue = {
  code: 'mcp-close-failed',
  message: 'MCP connection cleanup did not complete.',
};
type Issue = { readonly code: string; readonly message: string };
interface Allocation {
  readonly instanceId: string;
  readonly record: McpAuthorityRecord;
  readonly release: () => void;
  redactValues: readonly string[];
  readonly abort: AbortController;
  readonly detachPreparationSignal: () => void;
  connection?: McpConnection;
  stale: boolean;
  closed: boolean;
  closing: boolean;
  issue?: Issue;
  disposal?: Promise<void>;
}

export interface McpExtensionSourceOptions {
  readonly store: McpAuthorityStore;
  readonly readHostVariable?: (name: string) => string | undefined;
  readonly connect?: typeof connectMcp;
  readonly connectHttp?: typeof connectMcpHttp;
  /** Receives the prompt reader once, when the source is created. */
  readonly onPromptApi?: (api: McpPromptApi) => void;
  /** Receives the resource reader once, when the source is created. */
  readonly onResourceReader?: (
    read: (serverId: string, uri: string, signal: AbortSignal) => Promise<McpResourceReadout>,
  ) => void;
  readonly reservedPluginIds?: () => Promise<readonly string[]>;
  /** Applies the validated log exactly once inside the paired authority update. */
  readonly installAuthoritySync?: (applyValidatedLog: () => void) => void;
  readonly assertCreateAllowedSync?: (pluginId: string) => void;
  /** Routes validated-log and persisted protocol failures into combined authority fallback. */
  readonly onAuthorityFailureSync?: (cause: unknown) => never;
}

function pluginId(id: string): string {
  return `mcp-${id}`;
}

function declaredIds(log: McpAuthorityLog): readonly string[] {
  return log.records
    .filter((record) => !record.removed)
    .map((record) => pluginId(record.config.id));
}

function identity(record: McpAuthorityRecord): string {
  return JSON.stringify([record.config.id, record.configDigest]);
}
function mappedName(id: string, name: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 10) || 'tool';
  return `mcp_${id}_${slug}_${createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16)}`;
}
function redactText(text: string, values: readonly string[]): string {
  const secrets = [...new Set(values.filter((value) => value.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (secrets.length === 0) return text;
  let cursor = 0;
  const parts: string[] = [];
  while (cursor < text.length) {
    let next = -1;
    let selected = '';
    for (const secret of secrets) {
      const position = text.indexOf(secret, cursor);
      if (position >= 0 && (next < 0 || position < next)) {
        next = position;
        selected = secret;
      }
    }
    if (next < 0) break;
    parts.push(text.slice(cursor, next), '[REDACTED]');
    cursor = next + selected.length;
  }
  parts.push(text.slice(cursor));
  return parts.join('');
}
function redactJson(
  value: Readonly<Record<string, unknown>>,
  values: readonly string[],
): Readonly<Record<string, unknown>> {
  function copyJson(child: unknown): unknown {
    if (typeof child === 'string') return redactText(child, values);
    if (Array.isArray(child)) return Object.freeze(child.map(copyJson));
    if (child === null || typeof child !== 'object') return child;
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(child)) {
      // Annotation text is a display projection. Redacted-key collisions use
      // the last source value; exact tool identities and schemas are separate.
      Object.defineProperty(copy, redactText(key, values), {
        value: copyJson(entry),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return Object.freeze(copy);
  }
  return copyJson(value) as Readonly<Record<string, unknown>>;
}

/** Launch is allowed only while the files on disk still hash to the trusted digest. */
async function assertContentUnchanged(
  record: McpAuthorityRecord,
  readHostVariable?: (name: string) => string | undefined,
): Promise<void> {
  if (record.policyVersion !== 2) throw new McpAuthorityError('mcp-content-changed');
  const contentDigest = await computeMcpContentDigest(
    record.config,
    readHostVariable === undefined ? {} : { readHostVariable },
  );
  if (mcpConfigDigestV2(record.config, contentDigest) !== record.configDigest)
    throw new McpAuthorityError('mcp-content-changed');
}

function safeIssue(error: unknown): Issue {
  if (error instanceof McpAuthorityError && error.code === 'mcp-content-changed')
    return contentChangedIssue;
  if (error instanceof McpClientError)
    return { code: error.code, message: new McpClientError(error.code).message };
  return unavailable;
}
function conflict(): McpAuthorityError {
  return new McpAuthorityError('mcp-conflict');
}
function invalid(): McpAuthorityError {
  return new McpAuthorityError('mcp-invalid');
}

/** Server-owned launch authority and exact generation-owned connection resources. */
export function createMcpExtensionSource(options: McpExtensionSourceOptions): {
  register: ExtensionSourceFactory;
  facade(coordinator: ExtensionCoordinator): ServerMcpManager;
  declaredPluginIds(): readonly string[];
  inspectDeclaredPluginIds(signal: AbortSignal): Promise<readonly string[]>;
  setDeniedPluginIdsSync(ids: ReadonlySet<string>): void;
  refresh(): Promise<void>;
  /**
   * Reads one resource of a trusted, enabled and connected service. The URI must be listed by
   * the service or match one of its resource templates.
   */
  readResource(serverId: string, uri: string, signal: AbortSignal): Promise<McpResourceReadout>;
  close(): Promise<void>;
} {
  let log = emptyLog;
  let revision = 0;
  let deniedIds: ReadonlySet<string> = new Set();
  let observer: ExtensionAuthorityObserver | undefined;
  let registered = false;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let nextInstance = 0;
  let allocations = 0;
  const ledger = new Map<string, Allocation>();
  const failed = new Map<string, Issue>();
  const cleanupErrors: Issue[] = [];
  const connect = options.connect ?? connectMcp;
  const connectHttp = options.connectHttp ?? connectMcpHttp;

  function ensureOpen(): void {
    if (closed) throw new McpAuthorityError('mcp-closed');
  }
  function eligible(record: McpAuthorityRecord): boolean {
    return (
      !record.removed &&
      record.enabled &&
      record.policyVersion === 2 &&
      record.trustedDigest === record.configDigest &&
      !deniedIds.has(pluginId(record.config.id))
    );
  }
  function eligibleIdentities(): ExtensionIdentity[] {
    return log.records
      .filter(eligible)
      .map((record) => ({ pluginId: pluginId(record.config.id), identity: identity(record) }));
  }
  function snapshot(): ExtensionSourceSnapshot {
    return {
      stamp: { revision, trustSequence: log.sequence },
      eligible: eligibleIdentities(),
    };
  }
  function observeChange(
    before: readonly ExtensionIdentity[],
    current: ExtensionSourceSnapshot,
    immediate = false,
    affectedId?: string,
  ): void {
    const affectedIds = new Set<string>(affectedId === undefined ? [] : [pluginId(affectedId)]);
    for (const previous of before) {
      if (!current.eligible.some((item) => item.identity === previous.identity)) {
        affectedIds.add(previous.pluginId);
      }
    }
    observer?.(sourceId, { snapshot: current, affectedIds: [...affectedIds], immediate });
  }
  async function inspectDeclaredPluginIds(signal: AbortSignal): Promise<readonly string[]> {
    signal.throwIfAborted();
    ensureOpen();
    const knownPrefix = log.events;
    let observed: McpAuthorityLog;
    try {
      observed = await options.store.read({ knownPrefix });
    } finally {
      signal.throwIfAborted();
      ensureOpen();
    }
    return declaredIds(validateMcpAuthorityLog(observed, knownPrefix));
  }
  function setDeniedPluginIdsSync(ids: ReadonlySet<string>): void {
    const before = eligibleIdentities();
    deniedIds = new Set(ids);
    const current = eligibleIdentities();
    if (!isDeepStrictEqual(before, current)) {
      revision++;
      observeChange(before, {
        stamp: { revision, trustSequence: log.sequence },
        eligible: current,
      });
    }
  }
  function failAuthoritySync(cause: unknown): never {
    if (options.onAuthorityFailureSync !== undefined) options.onAuthorityFailureSync(cause);
    throw cause;
  }
  function install(input: unknown, immediate = false, affectedId?: string): boolean {
    let next: McpAuthorityLog;
    try {
      next = validateMcpAuthorityLog(input, log.events);
    } catch (cause: unknown) {
      failAuthoritySync(cause);
    }
    let changed = false;
    function applyValidatedLog(): void {
      if (isDeepStrictEqual(log, next)) return;
      const before = eligibleIdentities();
      if (!isDeepStrictEqual(log.records, next.records)) revision++;
      log = next;
      changed = true;
      observeChange(before, snapshot(), immediate, affectedId);
    }
    if (options.installAuthoritySync === undefined) applyValidatedLog();
    else options.installAuthoritySync(applyValidatedLog);
    return changed;
  }
  async function refresh(): Promise<void> {
    ensureOpen();
    let next: McpAuthorityLog;
    try {
      next = await options.store.read({ knownPrefix: log.events });
    } catch (cause: unknown) {
      failAuthoritySync(cause);
    }
    ensureOpen();
    install(next);
  }
  function reserve(count: number): Array<() => void> {
    if (allocations + count > capacity) throw new ExtensionPreparationError();
    allocations += count;
    return Array.from({ length: count }, () => {
      let released = false;
      return () => {
        if (!released) {
          released = true;
          allocations--;
        }
      };
    });
  }
  function disposeAllocation(allocation: Allocation): Promise<void> {
    allocation.disposal ??= (async () => {
      allocation.closing = true;
      allocation.detachPreparationSignal();
      allocation.abort.abort(new McpClientError('mcp-cancelled'));
      try {
        await allocation.connection?.close();
        allocation.release();
        ledger.delete(allocation.instanceId);
      } catch {
        allocation.issue = cleanupIssue;
        cleanupErrors.push(cleanupIssue);
        throw new Error(cleanupIssue.message);
      }
    })();
    return allocation.disposal;
  }
  async function close(): Promise<void> {
    if (closePromise !== undefined) return closePromise;
    closed = true;
    for (const entry of ledger.values()) entry.abort.abort(new McpClientError('mcp-cancelled'));
    closePromise = (async () => {
      await Promise.allSettled([...ledger.values()].map(disposeAllocation));
      if (cleanupErrors.length) throw new Error(cleanupIssue.message);
    })();
    return closePromise;
  }

  /** The newest connection of a trusted, enabled, connected service whose digest is current. */
  function liveEntry(serverId: string, has: (connection: McpConnection) => boolean) {
    const current = log.records.find((record) => record.config.id === serverId)?.configDigest;
    return [...ledger.values()]
      .filter(
        (entry) =>
          entry.record.config.id === serverId &&
          eligible(entry.record) &&
          !entry.closed &&
          !entry.closing &&
          entry.connection !== undefined &&
          has(entry.connection) &&
          entry.record.configDigest === current,
      )
      .sort((a, b) => Number(b.instanceId.slice(4)) - Number(a.instanceId.slice(4)))[0];
  }

  async function readResource(
    serverId: string,
    uri: string,
    signal: AbortSignal,
  ): Promise<McpResourceReadout> {
    ensureOpen();
    const entry = liveEntry(serverId, (connection) => connection.readResource !== undefined);
    const connection = entry?.connection;
    if (entry === undefined || connection?.readResource === undefined)
      throw new McpResourceError('mcp-resource-unavailable');
    const listed = connection.resources?.find((resource) => resource.uri === uri);
    const templated = (connection.resourceTemplates ?? []).some((template) =>
      matchesResourceTemplate(template.uriTemplate, uri),
    );
    if (listed === undefined && !templated) throw new McpResourceError('mcp-resource-not-listed');
    let contents: readonly McpResourceContent[];
    try {
      contents = await connection.readResource(uri, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof McpClientError && error.code === 'mcp-cancelled') throw error;
      throw new McpResourceError('mcp-resource-failed');
    }
    return {
      serverLabel: redactText(entry.record.config.label, entry.redactValues),
      ...(listed === undefined ? {} : { name: redactText(listed.name, entry.redactValues) }),
      ...(listed?.mimeType === undefined ? {} : { mimeType: listed.mimeType }),
      contents,
      redactValues: entry.redactValues,
    };
  }

  /** Prompts of every trusted, enabled and connected service, in service-id order. */
  function listPrompts(): readonly McpPromptEntry[] {
    if (closed) return [];
    const ids = [...new Set([...ledger.values()].map((entry) => entry.record.config.id))].sort();
    return ids.flatMap((serverId) => {
      const entry = liveEntry(serverId, (connection) => connection.getPrompt !== undefined);
      return (entry?.connection?.prompts ?? []).map((prompt) => ({
        serverId,
        serverLabel: redactText(entry!.record.config.label, entry!.redactValues),
        name: prompt.name,
        ...(prompt.title === undefined
          ? {}
          : { title: redactText(prompt.title, entry!.redactValues) }),
        ...(prompt.description === undefined
          ? {}
          : { description: redactText(prompt.description, entry!.redactValues) }),
        arguments: prompt.arguments.map((argument) => ({
          name: argument.name,
          ...(argument.description === undefined
            ? {}
            : { description: redactText(argument.description, entry!.redactValues) }),
          ...(argument.required === true ? { required: true as const } : {}),
        })),
      }));
    });
  }

  async function getPrompt(
    serverId: string,
    name: string,
    args: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<McpPromptOutcome> {
    ensureOpen();
    const entry = liveEntry(serverId, (connection) => connection.getPrompt !== undefined);
    const connection = entry?.connection;
    if (entry === undefined || connection?.getPrompt === undefined)
      throw new McpPromptError('mcp-prompt-unavailable');
    const listed = connection.prompts?.find((prompt) => prompt.name === name);
    if (listed === undefined) throw new McpPromptError('mcp-prompt-not-listed');
    const declared = new Set(listed.arguments.map((argument) => argument.name));
    if (
      Object.keys(args).some((key) => !declared.has(key)) ||
      listed.arguments.some((argument) => argument.required === true && !(argument.name in args))
    )
      throw new McpPromptError('mcp-prompt-invalid-arguments');
    let result;
    try {
      result = await connection.getPrompt(name, args, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof McpClientError && error.code === 'mcp-cancelled') throw error;
      throw new McpPromptError('mcp-prompt-failed');
    }
    const secrets = entry.redactValues;
    return {
      serverLabel: redactText(entry.record.config.label, secrets),
      ...(result.description === undefined
        ? {}
        : { description: redactText(result.description, secrets) }),
      messages: result.messages.map((message) => ({
        role: message.role,
        parts: message.parts.map((part) =>
          part.type === 'text'
            ? { type: 'text' as const, text: redactText(part.text, secrets) }
            : part,
        ),
      })),
    };
  }

  options.onResourceReader?.(readResource);
  options.onPromptApi?.({ list: listPrompts, get: getPrompt });

  const register: ExtensionSourceFactory = (observe) => {
    if (registered) throw new Error('MCP source is already registered');
    registered = true;
    observer = observe;
    return {
      id: sourceId,
      snapshot,
      refresh,
      close,
      async prepare(stamp, { signal, excluded }): Promise<PreparedExtensionSource> {
        ensureOpen();
        const desired = log.records.filter(
          (record) => eligible(record) && !excluded.has(identity(record)),
        );
        const releases = reserve(desired.length);
        const items: PreparedExtensionItem[] = [];
        const failures: PreparedExtensionSource['failures'][number][] = [];
        const owned: Allocation[] = [];
        let disposal: Promise<void> | undefined;
        function dispose(): Promise<void> {
          disposal ??= (async () => {
            const outcomes = await Promise.allSettled(owned.map(disposeAllocation));
            if (outcomes.some((outcome) => outcome.status === 'rejected'))
              throw new Error(cleanupIssue.message);
          })();
          return disposal;
        }
        try {
          for (const [index, record] of desired.entries()) {
            const release = releases[index]!;
            const abort = new AbortController();
            const cancel = () => abort.abort(new McpClientError('mcp-cancelled'));
            const entry: Allocation = {
              instanceId: `mcp:${++nextInstance}`,
              record,
              release,
              redactValues: [],
              abort,
              detachPreparationSignal: () => signal.removeEventListener('abort', cancel),
              stale: false,
              closed: false,
              closing: false,
            };
            signal.addEventListener('abort', cancel, { once: true });
            if (signal.aborted) cancel();
            try {
              ensureOpen();
              if (abort.signal.aborted) throw new McpClientError('mcp-cancelled');
              await recheckMcpLaunchPaths(record.config);
              await assertContentUnchanged(record, options.readHostVariable);
              ensureOpen();
              const hostOptions =
                options.readHostVariable === undefined
                  ? {}
                  : { readHostVariable: options.readHostVariable };
              const callbacks = {
                signal: abort.signal,
                ...(record.config.callTimeoutMs === undefined
                  ? {}
                  : { callTimeoutMs: record.config.callTimeoutMs }),
                onStale: () => {
                  if (!entry.closed) entry.stale = true;
                },
                onClosed: () => {
                  entry.closed = true;
                  if (!entry.closing)
                    entry.issue = { code: 'mcp-closed', message: 'The MCP connection is closed.' };
                },
              };
              let location: { readonly cwd: string } | { readonly host: string };
              let redactValues: readonly string[];
              if (record.config.transport === 'http') {
                const resolved = resolveMcpHeaders(record.config, hostOptions);
                entry.redactValues = redactValues = resolved.redactValues;
                location = { host: new URL(record.config.url).host };
                ledger.set(entry.instanceId, entry);
                entry.connection = await connectHttp({
                  url: record.config.url,
                  headers: resolved.headers,
                  ...callbacks,
                });
              } else {
                const resolved = resolveMcpEnvironment(record.config, hostOptions);
                entry.redactValues = redactValues = resolved.redactValues;
                location = { cwd: record.config.cwd };
                ledger.set(entry.instanceId, entry);
                entry.connection = await connect({
                  command: record.config.command,
                  args: record.config.args,
                  cwd: record.config.cwd,
                  env: resolved.env,
                  ...callbacks,
                });
              }
              owned.push(entry);
              ensureOpen();
              const plugin = createMcpPlugin({
                serverId: record.config.id,
                label: record.config.label,
                ...location,
                connection: entry.connection,
                redactValues,
              });
              items.push({
                pluginId: plugin.manifest.id,
                identity: identity(record),
                instanceId: entry.instanceId,
                plugin,
                isReady: () => !entry.closed && !entry.closing,
                dispose: () => disposeAllocation(entry),
              });
              failed.delete(identity(record));
            } catch (error) {
              const issue = safeIssue(error);
              failed.set(identity(record), issue);
              if (entry.connection !== undefined) {
                if (!owned.includes(entry)) owned.push(entry);
                await disposeAllocation(entry).catch(() => undefined);
              } else if (
                !ledger.has(entry.instanceId) ||
                (error instanceof McpClientError && !error.cleanupFailed)
              ) {
                release();
                ledger.delete(entry.instanceId);
              } else {
                // Unknown factory failures cannot prove transport cleanup. Keep the slot.
                entry.closed = true;
                entry.issue = cleanupIssue;
                entry.closing = true;
                entry.disposal = Promise.reject(new Error(cleanupIssue.message));
                void entry.disposal.catch(() => undefined);
                cleanupErrors.push(cleanupIssue);
              }
              failures.push({
                pluginId: pluginId(record.config.id),
                identity: identity(record),
                kind: 'load',
                error: new McpClientError(issue.code as McpClientError['code']),
              });
            } finally {
              if (entry.connection === undefined) entry.detachPreparationSignal();
            }
          }
          return {
            stamp,
            items,
            failures,
            dispose,
            async recheck(recheckSignal) {
              if (recheckSignal.aborted) return false;
              await refresh();
              for (const entry of owned) {
                if (entry.closed || entry.closing) continue; // final sync readiness attributes EOF
                try {
                  await recheckMcpLaunchPaths(entry.record.config);
                  await assertContentUnchanged(entry.record, options.readHostVariable);
                } catch (error) {
                  const issue = safeIssue(error);
                  const reported = issue === contentChangedIssue ? issue : unavailable;
                  entry.closed = true;
                  entry.issue = reported;
                  failed.set(identity(entry.record), reported);
                }
              }
              return !recheckSignal.aborted;
            },
          };
        } catch (error) {
          for (const [index, release] of releases.entries()) {
            const reserved = desired[index]!;
            if (![...ledger.values()].some((entry) => entry.record === reserved)) release();
          }
          await dispose().catch(() => undefined);
          throw error;
        }
      },
    };
  };

  return {
    register,
    declaredPluginIds: () => declaredIds(log),
    inspectDeclaredPluginIds,
    setDeniedPluginIdsSync,
    refresh,
    readResource,
    close,
    facade(coordinator): ServerMcpManager {
      function project(): McpManagementSnapshot {
        const state = coordinator.snapshot();
        const generations = coordinator.retainedGenerations();
        const bindings = generations.flatMap((generation) =>
          generation.members.flatMap((member) => {
            if (member.sourceId !== sourceId || member.instanceId === undefined) return [];
            const allocation = ledger.get(member.instanceId);
            if (!allocation) return [];
            return [
              {
                allocation,
                generation: generation.generationId,
                current: generation.generationId === state.generation.id,
              },
            ];
          }),
        );
        const servers: McpServerRecord[] = log.records.flatMap((record) => {
          const own = bindings.filter(
            (binding) => binding.allocation.record.config.id === record.config.id,
          );
          const active = own.find((binding) => binding.current);
          const draining = own.filter((binding) => !binding.current);
          if (record.removed && own.length === 0) return [];
          const preparing = [...ledger.values()].some(
            (entry) =>
              entry.record.config.id === record.config.id &&
              entry.record.configDigest === record.configDigest &&
              !entry.closing &&
              !entry.closed &&
              !bindings.some((binding) => binding.allocation === entry),
          );
          const currentMatches = active?.allocation.record.configDigest === record.configDigest;
          const issue =
            currentMatches && active?.allocation.issue !== undefined
              ? active.allocation.issue
              : failed.get(identity(record));
          let status: McpServerRecord['state'];
          if (record.removed) status = 'removed';
          else if (record.policyVersion !== 2 && record.trustedDigest !== null) status = 'changed';
          else if (record.trustState === 'changed') status = 'changed';
          else if (record.trustedDigest !== record.configDigest) status = 'untrusted';
          else if (!record.enabled) status = 'disabled';
          else if (issue?.code === contentChangedIssue.code && !preparing) status = 'changed';
          else if (preparing) status = 'connecting';
          else if (currentMatches && active && !active.allocation.closed) status = 'loaded';
          else status = 'failed';
          const displayConnection = active?.allocation.connection;
          return [
            {
              config: record.config,
              configDigest: record.configDigest,
              ...(record.trustedDigest === null ? {} : { trustedDigest: record.trustedDigest }),
              enabled: record.enabled,
              state: status,
              stale: active?.allocation.stale ?? false,
              ...(active === undefined
                ? {}
                : {
                    active: {
                      generation: active.generation,
                      configDigest: active.allocation.record.configDigest,
                    },
                  }),
              drainingGenerations: draining.map((binding) => ({
                generation: binding.generation,
                configDigest: binding.allocation.record.configDigest,
              })),
              resources: (displayConnection?.resources ?? []).map((resource) => ({
                uri: resource.uri,
                name: redactText(resource.name, active?.allocation.redactValues ?? []),
                ...(resource.description === undefined
                  ? {}
                  : {
                      description: redactText(
                        resource.description,
                        active?.allocation.redactValues ?? [],
                      ),
                    }),
                ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
                ...(resource.size === undefined ? {} : { size: resource.size }),
              })),
              resourceTemplates: (displayConnection?.resourceTemplates ?? []).map((template) => ({
                uriTemplate: template.uriTemplate,
                name: redactText(template.name, active?.allocation.redactValues ?? []),
                ...(template.description === undefined
                  ? {}
                  : {
                      description: redactText(
                        template.description,
                        active?.allocation.redactValues ?? [],
                      ),
                    }),
                ...(template.mimeType === undefined ? {} : { mimeType: template.mimeType }),
              })),
              tools: (displayConnection?.tools ?? []).map((tool) => ({
                ...tool,
                description: redactText(tool.description, active?.allocation.redactValues ?? []),
                ...(tool.annotations === undefined
                  ? {}
                  : {
                      annotations: redactJson(
                        tool.annotations,
                        active?.allocation.redactValues ?? [],
                      ),
                    }),
                toolName: mappedName(record.config.id, tool.name),
              })),
              ...(record.reviewed === null ? {} : { reviewedConfig: record.reviewed.config }),
              ...(record.policyVersion !== 2 && record.trustedDigest !== null
                ? { issue: outdatedPolicyIssue }
                : status === 'changed' && issue?.code === contentChangedIssue.code
                  ? { issue }
                  : (status === 'failed' || status === 'connecting') && issue !== undefined
                    ? { issue }
                    : status === 'failed'
                      ? { issue: unavailable }
                      : {}),
            },
          ];
        });
        return { authoritySequence: log.sequence, generation: state.generation, servers };
      }
      function requireSequence(expected: number): void {
        if (!Number.isSafeInteger(expected) || expected < 0) throw invalid();
        if (expected !== log.sequence) throw conflict();
      }
      function recordOf(id: string): McpAuthorityRecord {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 24) throw invalid();
        const record = log.records.find((record) => record.config.id === id);
        if (!record || record.removed) throw new McpAuthorityError('mcp-not-found');
        return record;
      }
      async function mutation(
        expected: number,
        command: () => Promise<McpAuthorityCommand | undefined>,
        immediate = false,
        targetId?: string,
      ): Promise<McpMutationResult> {
        let decisionSequence = expected;
        const result = await coordinator.mutate(
          sourceId,
          async ({ assertOpenSync }) => {
            await refresh();
            requireSequence(expected);
            const requested = await command();
            let installed = false;
            if (requested !== undefined) {
              if (requested.kind === 'create') {
                options.assertCreateAllowedSync?.(pluginId(requested.config.id));
              }
              assertOpenSync();
              let next: McpAuthorityMutation;
              try {
                next = await options.store.mutate(requested, {
                  expectedSequence: expected,
                  knownPrefix: log.events,
                });
              } catch (cause: unknown) {
                if (
                  cause instanceof McpAuthorityError &&
                  (cause.code === 'mcp-authority-protocol' ||
                    cause.code === 'mcp-authority-storage')
                )
                  failAuthoritySync(cause);
                throw cause;
              }
              ensureOpen();
              installed = install(next, immediate, targetId);
            }
            decisionSequence = log.sequence;
            if (!installed && immediate && targetId !== undefined)
              coordinator.retryImmediateRevocation(sourceId, pluginId(targetId));
          },
          { force: true },
        );
        const view = project();
        const failures = result.failed
          .filter((failure) => failure.origin !== 'managed')
          .map((failure) => ({
            id: failure.sourceId === sourceId ? failure.pluginId.slice(4) : failure.pluginId,
            error: {
              code: failure.error.code,
              message: 'An extension could not be loaded into the generation.',
            },
          }));
        return {
          ...view,
          result: {
            decisionSequence,
            applied: result.error === undefined && result.failed.length === 0,
            unchanged: result.unchanged,
            failed: failures,
            ...(result.error === undefined
              ? {}
              : {
                  error:
                    result.error.message === extensionPublicationIssue.message
                      ? extensionPublicationIssue
                      : {
                          code: 'plugin-reload-failed',
                          message: 'Extension generation could not be rebuilt.',
                        },
                }),
          },
        };
      }
      async function configuration(
        expected: number,
        input: McpServerConfig,
        id?: string,
      ): Promise<McpMutationResult> {
        return mutation(expected, async () => {
          const config = await normalizeMcpServerConfig(input);
          if (id !== undefined && config.id !== id) throw invalid();
          if (
            id === undefined &&
            ((await options.reservedPluginIds?.()) ?? []).includes(pluginId(config.id))
          )
            throw conflict();
          const contentDigest = await computeMcpContentDigest(
            config,
            options.readHostVariable === undefined
              ? {}
              : { readHostVariable: options.readHostVariable },
          );
          return { kind: id === undefined ? 'create' : 'update', config, contentDigest };
        });
      }
      const decide = (
        kind: 'disable' | 'revoke' | 'remove',
        id: string,
        expected: number,
        immediate = false,
      ) => mutation(expected, async () => ({ kind, serverId: id }), immediate, id);
      return {
        snapshot: project,
        configure: (expected, config) => configuration(expected, config),
        update: (id, expected, config) => configuration(expected, config, id),
        trust: (id, expected, configDigest) =>
          mutation(expected, async () => {
            const record = recordOf(id);
            await recheckMcpLaunchPaths(record.config);
            // Trust binds to the content the user reviewed; changed files need a fresh review.
            if (record.policyVersion !== 2) throw conflict();
            await assertContentUnchanged(record, options.readHostVariable);
            return { kind: 'trust', serverId: id, configDigest };
          }),
        enable: (id, expected, configDigest) =>
          mutation(expected, async () => ({ kind: 'enable', serverId: id, configDigest })),
        disable: (id, expected, immediate) => decide('disable', id, expected, immediate?.immediate),
        revoke: (id, expected, immediate) => decide('revoke', id, expected, immediate?.immediate),
        remove: (id, expected, immediate) => decide('remove', id, expected, immediate?.immediate),
        reload: (expected) => mutation(expected, async () => undefined),
      };
    },
  };
}
