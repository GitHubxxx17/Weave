import { qualifyCommandName, type PluginCommand, type PluginInfo } from '@weave/plugin';
import { builtinActionCommands, builtinCommandsId } from '@weave/plugin-builtins';
import type { McpPromptEntry } from './mcp-source.js';
import type { CommandListItem } from './plugin-catalog.js';

/** The commands of one generation as `GET /commands` lists them, and what clashes with a built-in. */
export interface CommandCatalog {
  readonly commands: readonly CommandListItem[];
  /** Plugin id to the names of its commands that a built-in command reserves. */
  readonly shadowed: ReadonlyMap<string, readonly string[]>;
}

/**
 * Builds the one command list. Built-in actions come first, then the commands
 * the builtin plugin contributes (`/review`), then every plugin command in
 * registration order. Built-in names are reserved: a plugin command with such a
 * name is still listed, flagged `shadowed`, and only its qualified name works.
 * Plugins may share a name; each command keeps its own plugin.
 *
 * `collected` is what `weave.commands` delivered, in registration order. The
 * contribution callback does not say who contributed, so each plugin takes the
 * next collected command of every name it contributed, in its own order.
 */
export function buildCommandCatalog(
  plugins: readonly Pick<PluginInfo, 'manifest' | 'contributed'>[],
  collected: readonly PluginCommand[],
): CommandCatalog {
  const pending = new Map<string, PluginCommand[]>();
  for (const command of collected) {
    const queue = pending.get(command.name);
    if (queue === undefined) pending.set(command.name, [command]);
    else queue.push(command);
  }
  const owned = plugins.flatMap((info) =>
    info.contributed.commands.flatMap((name) => {
      const command = pending.get(name)?.shift();
      return command === undefined ? [] : [{ pluginId: info.manifest.id, command }];
    }),
  );

  const actions = builtinActionCommands.map((action): CommandListItem => ({
    name: action.name,
    qualifiedName: action.name,
    title: action.title,
    description: action.description,
    argumentsHint: action.argumentsHint,
    source: 'builtin',
    kind: 'action',
  }));
  const builtinPrompts = owned
    .filter((entry) => entry.pluginId === builtinCommandsId)
    .map(({ command }): CommandListItem => ({
      ...command,
      qualifiedName: command.name,
      source: 'builtin',
      kind: 'prompt',
    }));
  const reserved = new Set([...actions, ...builtinPrompts].map((item) => item.name));

  const shadowed = new Map<string, string[]>();
  const pluginCommands = owned
    .filter((entry) => entry.pluginId !== builtinCommandsId)
    .map(({ pluginId, command }): CommandListItem => {
      const isShadowed = reserved.has(command.name);
      if (isShadowed) shadowed.set(pluginId, [...(shadowed.get(pluginId) ?? []), command.name]);
      return {
        ...command,
        qualifiedName: qualifyCommandName(pluginId, command.name),
        source: 'plugin',
        kind: 'prompt',
        pluginId,
        ...(isShadowed ? { shadowed: true as const } : {}),
      };
    });

  return { commands: [...actions, ...builtinPrompts, ...pluginCommands], shadowed };
}

/**
 * Commands for the prompts of trusted, connected MCP services. The qualified name is
 * `<service id>:<prompt name>` and always works; a prompt whose bare name a built-in reserves
 * is flagged `shadowed`. Selecting one asks for its arguments and puts the returned text into the
 * draft; nothing is sent without the user.
 */
export function buildMcpPromptCommands(
  prompts: readonly McpPromptEntry[],
  reserved: ReadonlySet<string>,
): readonly CommandListItem[] {
  return prompts.map((prompt): CommandListItem => ({
    name: prompt.name,
    qualifiedName: `${prompt.serverId}:${prompt.name}`,
    title: prompt.title ?? prompt.name,
    ...(prompt.description === undefined ? {} : { description: prompt.description }),
    source: 'mcp',
    kind: 'prompt',
    ...(reserved.has(prompt.name) ? { shadowed: true as const } : {}),
    mcp: {
      serverId: prompt.serverId,
      promptName: prompt.name,
      arguments: prompt.arguments.map((argument) => ({ ...argument })),
    },
  }));
}
