import { type PluginContributes, type PluginInfo } from '@weave/plugin';
import type { PluginHostSnapshot } from '@weave/plugin-host';
import {
  localPluginMetadataSchema,
  localPluginSummarySchema,
  pluginGenerationSchema,
  pluginIssueSchema,
  pluginReloadResultSchema,
} from './plugin-management-types.js';
import { z } from 'zod';

/** Who put a plugin into the Server. */
export type PluginOrigin = 'builtin' | 'registered' | 'kernel' | 'local';

const nameListSchema = z.array(z.string());

/**
 * One plugin as the Server lists it. `contributes` and `permissions` are what
 * the manifest declares and are left out when it declares nothing; `provides`
 * is what the plugin actually added, which the manifest does not have to list.
 */
export const pluginListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string().optional(),
  origin: z.enum(['builtin', 'registered', 'kernel', 'local']),
  state: z.enum([
    'loaded',
    'pending-trust',
    'changed',
    'disabled',
    'failed',
    'invalid',
    'incompatible',
  ]),
  error: pluginIssueSchema.optional(),
  local: localPluginMetadataSchema.optional(),
  host: z.enum(['in-process', 'mcp', 'subprocess', 'declarative']),
  capabilities: z.array(
    z.enum(['tool', 'llm-provider', 'prompt', 'event', 'command', 'skill', 'panel']),
  ),
  engines: z.object({ weave: z.string() }).optional(),
  contributes: z
    .object({
      tools: nameListSchema.optional(),
      providers: nameListSchema.optional(),
      promptSections: nameListSchema.optional(),
      events: nameListSchema.optional(),
      commands: nameListSchema.optional(),
      skills: nameListSchema.optional(),
      panels: nameListSchema.optional(),
      hooks: nameListSchema.optional(),
      services: nameListSchema.optional(),
    })
    .optional(),
  permissions: z.array(z.string()).optional(),
  /** High-risk hooks the plugin subscribed to without declaring them; inactive until confirmed. */
  pendingHooks: z.array(z.string()).optional(),
  /** Commands of this plugin whose names a built-in command reserves; only `<id>:<name>` reaches them. */
  shadowedCommands: z.array(z.string()).optional(),
  provides: z.object({
    tools: nameListSchema,
    providers: nameListSchema,
    promptSections: nameListSchema,
    events: nameListSchema,
    commands: nameListSchema,
    skills: nameListSchema.default([]),
    panels: nameListSchema.default([]),
    hooks: nameListSchema,
    services: nameListSchema,
  }),
});

export type PluginListItem = z.infer<typeof pluginListItemSchema>;

/** Response body of `GET /plugins`. */
export const pluginListResponseSchema = z.object({
  plugins: z.array(pluginListItemSchema),
  generation: pluginGenerationSchema.optional(),
  local: localPluginSummarySchema.optional(),
});

/** A successful decision may still report a failed generation rebuild. */
export const pluginMutationResponseSchema = pluginListResponseSchema.extend({
  local: localPluginSummarySchema,
  result: pluginReloadResultSchema,
});

/**
 * One slash command as `GET /commands` lists it. The list holds every command
 * whatever its source: `builtin` commands are Weave's own, `plugin` commands
 * come from a plugin (`pluginId`), `mcp` is reserved for MCP prompts. A
 * `prompt` command carries the template Studio expands; an `action` command is
 * executed by Studio itself and carries none.
 */
export const commandListItemSchema = z
  .object({
    /** What the user types after the slash. */
    name: z.string(),
    /** Always reaches this command: the name for built-ins, `<pluginId>:<name>` for plugins. */
    qualifiedName: z.string(),
    title: z.string(),
    description: z.string().optional(),
    /** How the command takes arguments, when it does. */
    argumentsHint: z.string().optional(),
    source: z.enum(['builtin', 'plugin', 'mcp']),
    kind: z.enum(['prompt', 'action']),
    pluginId: z.string().optional(),
    prompt: z.string().optional(),
    /** A plugin or MCP command whose name is reserved by a built-in: only the qualified name reaches it. */
    shadowed: z.literal(true).optional(),
    /** Where an MCP prompt command is run: its service, prompt name and declared arguments. */
    mcp: z
      .object({
        serverId: z.string(),
        promptName: z.string(),
        arguments: z.array(
          z.object({
            name: z.string(),
            description: z.string().optional(),
            required: z.literal(true).optional(),
          }),
        ),
      })
      .optional(),
  })
  .refine(
    (item) => (item.kind === 'prompt' && item.source !== 'mcp') === (item.prompt !== undefined),
    {
      message: 'A prompt command carries a prompt, except an MCP prompt; an action carries none',
    },
  )
  .refine(
    (item) =>
      (item.source === 'mcp') === (item.mcp !== undefined) &&
      (item.source !== 'mcp' || item.kind === 'prompt'),
    {
      message: 'Only MCP commands name their service and prompt',
    },
  )
  .refine((item) => (item.source === 'plugin') === (item.pluginId !== undefined), {
    message: 'Only plugin commands name their plugin',
  });

export type CommandListItem = z.infer<typeof commandListItemSchema>;

/** Response body of `GET /commands`. */
export const commandListResponseSchema = z.object({ commands: z.array(commandListItemSchema) });

function declared(contributes: PluginContributes): NonNullable<PluginListItem['contributes']> {
  return {
    ...(contributes.tools === undefined ? {} : { tools: [...contributes.tools] }),
    ...(contributes.providers === undefined ? {} : { providers: [...contributes.providers] }),
    ...(contributes.promptSections === undefined
      ? {}
      : { promptSections: [...contributes.promptSections] }),
    ...(contributes.events === undefined ? {} : { events: [...contributes.events] }),
    ...(contributes.commands === undefined ? {} : { commands: [...contributes.commands] }),
    ...(contributes.skills === undefined ? {} : { skills: [...contributes.skills] }),
    ...(contributes.panels === undefined ? {} : { panels: [...contributes.panels] }),
    ...(contributes.hooks === undefined ? {} : { hooks: [...contributes.hooks] }),
    ...(contributes.services === undefined ? {} : { services: [...contributes.services] }),
  };
}

/** Turns what the kernel knows about a plugin into the Server's list item. */
export function describePlugin(
  info: PluginInfo,
  origin: PluginOrigin,
  shadowedCommands: readonly string[] = [],
): PluginListItem {
  const { manifest, contributed } = info;
  return pluginListItemSchema.parse({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    origin,
    state: 'loaded',
    host: manifest.host ?? 'in-process',
    capabilities: [...manifest.capabilities],
    ...(manifest.engines === undefined ? {} : { engines: { weave: manifest.engines.weave } }),
    ...(manifest.contributes === undefined ? {} : { contributes: declared(manifest.contributes) }),
    ...(manifest.permissions === undefined ? {} : { permissions: [...manifest.permissions] }),
    ...(info.pendingHooks.length === 0 ? {} : { pendingHooks: [...info.pendingHooks] }),
    ...(shadowedCommands.length === 0 ? {} : { shadowedCommands: [...shadowedCommands] }),
    provides: {
      tools: [...contributed.tools],
      providers: [...contributed.providers],
      promptSections: [...contributed.promptSections],
      events: [...contributed.events],
      commands: [...contributed.commands],
      skills: [...contributed.skills],
      panels: [...contributed.panels],
      hooks: [...contributed.hooks],
      services: [...contributed.services],
    },
  });
}

/** Desired local records replace the current generation's local catalog entries. */
export function projectPluginCatalog(
  catalog: readonly PluginListItem[],
  snapshot: PluginHostSnapshot,
): PluginListItem[] {
  const active = new Map(snapshot.generation.plugins.map((plugin) => [plugin.id, plugin]));
  const actual = new Map(catalog.map((plugin) => [plugin.id, plugin]));
  const seen = new Set<string>();
  function first(id: string): boolean {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }
  const nonLocal = catalog
    .filter((plugin) => plugin.origin !== 'local' && !active.has(plugin.id) && first(plugin.id))
    .map((plugin) => pluginListItemSchema.parse({ ...plugin, state: 'loaded' }));
  const localRecords = snapshot.plugins.filter((record) => first(record.id));
  const local = localRecords.map((record) => {
    const { candidate, trusted } = record;
    const manifest = candidate.manifest;
    const digest = candidate.status === 'ready' ? candidate.digest : undefined;
    const error = record.error ?? (candidate.status === 'ready' ? undefined : candidate.issue);
    const provides =
      record.state === 'loaded' &&
      digest !== undefined &&
      active.get(record.id)?.digest === digest &&
      record.active?.digest === digest &&
      record.active.generation === snapshot.generation.id
        ? actual.get(record.id)?.provides
        : undefined;
    const pendingHooks = provides === undefined ? undefined : actual.get(record.id)?.pendingHooks;
    const shadowedCommands =
      provides === undefined ? undefined : actual.get(record.id)?.shadowedCommands;
    return pluginListItemSchema.parse({
      id: record.id,
      name: manifest?.name ?? record.id,
      version: manifest?.version ?? 'unknown',
      ...(manifest?.description === undefined ? {} : { description: manifest.description }),
      origin: 'local',
      state: record.state,
      host: manifest?.host ?? 'in-process',
      capabilities: manifest?.capabilities ?? [],
      ...(manifest?.engines === undefined ? {} : { engines: manifest.engines }),
      ...(manifest?.contributes === undefined
        ? {}
        : { contributes: declared(manifest.contributes) }),
      ...(manifest?.permissions === undefined ? {} : { permissions: [...manifest.permissions] }),
      ...(pendingHooks === undefined ? {} : { pendingHooks: [...pendingHooks] }),
      ...(shadowedCommands === undefined ? {} : { shadowedCommands: [...shadowedCommands] }),
      ...(error === undefined ? {} : { error }),
      provides: provides ?? {
        tools: [],
        providers: [],
        promptSections: [],
        events: [],
        commands: [],
        skills: [],
        panels: [],
        hooks: [],
        services: [],
      },
      local: {
        directory: candidate.directory,
        ...(digest === undefined ? {} : { digest }),
        enabled: trusted?.enabled ?? false,
        ...(manifest === undefined ? {} : { manifest }),
        ...(trusted === undefined
          ? {}
          : {
              trusted: {
                digest: trusted.digest,
                trustedAt: trusted.trustedAt,
                manifest: trusted.manifest,
              },
            }),
        ...(record.active === undefined ? {} : { active: record.active }),
      },
    });
  });
  return [...nonLocal, ...local];
}
