import type { SlashCommand } from './command-types.js';

/**
 * What a built-in action does when it runs, keyed by the action's name. The
 * Server lists which commands exist; Studio only knows how to execute these.
 */
export type CommandActions = Readonly<Record<string, (args: string) => void>>;

/** Whether the command is one Studio can run: a built-in action it has a function for. */
export function isRunnableAction(command: SlashCommand, actions: CommandActions): boolean {
  return (
    command.kind === 'action' &&
    command.source === 'builtin' &&
    Object.hasOwn(actions, command.name)
  );
}

/**
 * The commands Studio can offer: prompt commands as listed, actions only when
 * Studio has a function for them. An action the Server lists that Studio does
 * not know is left out, so nothing is shown that cannot run.
 */
export function usableCommands(
  commands: readonly SlashCommand[],
  actions: CommandActions,
  options: { readonly mcpPrompts?: boolean } = {},
): readonly SlashCommand[] {
  return commands.filter(
    (command) =>
      (command.kind === 'prompt' && command.prompt !== undefined) ||
      (options.mcpPrompts === true && command.source === 'mcp' && command.mcp !== undefined) ||
      isRunnableAction(command, actions),
  );
}
