import type { McpServerConfig, McpServerRecord, McpStdioServerConfig } from './mcp-types.js';

/** The exact canonical configuration and CAS tokens a user opened for review. */
export interface McpReview {
  readonly config: McpServerConfig;
  readonly configDigest: string;
  readonly authoritySequence: number;
  readonly reviewEpoch: number;
  readonly reviewedConfig?: McpServerConfig;
}

export interface McpConfigChange {
  readonly field:
    | 'label'
    | 'transport'
    | 'command'
    | 'args'
    | 'cwd'
    | 'env'
    | 'contentPaths'
    | 'url'
    | 'headers'
    | 'callTimeoutMs';
  readonly before: string;
  readonly after: string;
}

function copyReferences(
  references: Readonly<Record<string, { readonly fromHostEnv: string }>>,
): Readonly<Record<string, { readonly fromHostEnv: string }>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(references).map(([target, reference]) => [
        target,
        Object.freeze({ fromHostEnv: reference.fromHostEnv }),
      ]),
    ),
  );
}

function copyConfig(config: McpServerConfig): McpServerConfig {
  if (config.transport === 'http')
    return Object.freeze({ ...config, headers: copyReferences(config.headers) });
  return Object.freeze({
    ...config,
    args: Object.freeze([...config.args]),
    ...(config.contentPaths === undefined
      ? {}
      : { contentPaths: Object.freeze([...config.contentPaths]) }),
    env: Object.freeze(
      Object.fromEntries(
        Object.entries(config.env).map(([target, reference]) => [
          target,
          Object.freeze({ fromHostEnv: reference.fromHostEnv }),
        ]),
      ),
    ),
  });
}

/** Later catalog updates cannot change the identity or contents being approved. */
export function createMcpReview(
  record: McpServerRecord,
  authoritySequence: number,
  reviewEpoch: number,
): McpReview {
  return Object.freeze({
    config: copyConfig(record.config),
    configDigest: record.configDigest,
    authoritySequence,
    reviewEpoch,
    ...(record.reviewedConfig === undefined
      ? {}
      : { reviewedConfig: copyConfig(record.reviewedConfig) }),
  });
}

export const defaultMcpCallTimeoutSeconds = 120;

/** Human-readable timeout; an absent value is the 120 s default. */
export function describeCallTimeout(callTimeoutMs: number | undefined): string {
  return callTimeoutMs === undefined
    ? `${defaultMcpCallTimeoutSeconds} 秒（默认）`
    : `${callTimeoutMs / 1000} 秒`;
}

function referencesText(
  references: Readonly<Record<string, { readonly fromHostEnv: string }>>,
): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(references).sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

/** Ordered argv is compared literally; environment mapping order is irrelevant. */
export function diffMcpConfig(
  before: McpServerConfig,
  after: McpServerConfig,
): readonly McpConfigChange[] {
  const fields: McpConfigChange[] = [
    { field: 'label', before: before.label, after: after.label },
    { field: 'transport', before: before.transport, after: after.transport },
  ];
  const none = '（无）';
  if (before.transport === 'stdio' || after.transport === 'stdio') {
    const old = before.transport === 'stdio' ? before : undefined;
    const next = after.transport === 'stdio' ? after : undefined;
    fields.push(
      { field: 'command', before: old?.command ?? none, after: next?.command ?? none },
      {
        field: 'args',
        before: old === undefined ? none : JSON.stringify(old.args),
        after: next === undefined ? none : JSON.stringify(next.args),
      },
      { field: 'cwd', before: old?.cwd ?? none, after: next?.cwd ?? none },
      {
        field: 'env',
        before: old === undefined ? none : referencesText(old.env),
        after: next === undefined ? none : referencesText(next.env),
      },
      {
        field: 'contentPaths',
        before: old === undefined ? none : JSON.stringify(old.contentPaths ?? []),
        after: next === undefined ? none : JSON.stringify(next.contentPaths ?? []),
      },
    );
  }
  if (before.transport === 'http' || after.transport === 'http') {
    const old = before.transport === 'http' ? before : undefined;
    const next = after.transport === 'http' ? after : undefined;
    fields.push(
      { field: 'url', before: old?.url ?? none, after: next?.url ?? none },
      {
        field: 'headers',
        before: old === undefined ? none : referencesText(old.headers),
        after: next === undefined ? none : referencesText(next.headers),
      },
    );
  }
  fields.push({
    field: 'callTimeoutMs',
    before: describeCallTimeout(before.callTimeoutMs),
    after: describeCallTimeout(after.callTimeoutMs),
  });
  return fields.filter((change) => change.before !== change.after);
}

const absolutePath = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/** Absolute paths in `args` that are not yet bound through `contentPaths`. */
export function unboundArgumentPaths(
  args: readonly string[],
  contentPaths: readonly string[] = [],
): readonly string[] {
  return [...new Set(args.filter((arg) => absolutePath.test(arg)))].filter(
    (arg) => !contentPaths.includes(arg),
  );
}

/**
 * True for launchers that download and run code on every start (`npx`, `uvx`, `bunx`,
 * `pnpm dlx`), so file content binding cannot cover what actually runs.
 */
export function isPackageRunner(config: Pick<McpStdioServerConfig, 'command' | 'args'>): boolean {
  const name = (config.command.split(/[\\/]/).pop() ?? '')
    .toLowerCase()
    .replace(/\.(?:exe|cmd)$/, '');
  if (['npx', 'uvx', 'bunx', 'pnpx'].includes(name)) return true;
  return name === 'pnpm' && config.args[0] === 'dlx';
}

/** Host (and port) of a remote service address, for list display; falls back to the raw text. */
export function mcpHostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
