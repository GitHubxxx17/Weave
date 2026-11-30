import type { PickerCommand, SlashCommand } from './command-types.js';

/**
 * Built-in commands are handled by Studio itself and never reach the model as
 * a prompt. Keeping them in one table lets further built-ins (such as a
 * review command) join without touching the picker or the submit path.
 */
export interface BuiltinCommand {
  /** What the user types after the slash. */
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

export const builtinCommands: readonly BuiltinCommand[] = [
  {
    name: 'compact',
    title: '压缩上下文',
    description: '用模型摘要替换更早的对话，保留最近几轮',
  },
  {
    name: 'status',
    title: '查看会话状态',
    description: '模型、权限、上下文占用、压缩与运行状态',
  },
];

/** The id plugins use in `pluginId` for built-in entries of the picker. */
export const builtinPluginId = 'builtin';

/**
 * The picker's entries: built-ins first, then plugin commands. A plugin command
 * with the name of a built-in stays listed but flagged as a conflict; the
 * built-in always wins, so the plugin one can never run. Studio resolves this
 * on its own because the Server lists plugin commands without knowing Studio's
 * built-ins.
 */
export function pickerCommands(plugin: readonly SlashCommand[]): readonly PickerCommand[] {
  const names = new Set(builtinCommands.map((command) => command.name));
  return [
    ...builtinCommands.map((command): PickerCommand => ({
      name: command.name,
      title: command.title,
      description: command.description,
      prompt: '',
      pluginId: builtinPluginId,
      builtin: true,
    })),
    ...plugin.map((command): PickerCommand =>
      names.has(command.name) ? { ...command, conflict: true } : command,
    ),
  ];
}

/**
 * A draft that invokes a built-in: `/name`, optionally followed by whitespace
 * and arguments. Anything else, including an unknown `/name`, is not one.
 */
export function builtinInvocation(
  draft: string,
): { readonly command: BuiltinCommand; readonly args: string } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(draft.trim());
  if (match === null) return undefined;
  const command = builtinCommands.find((candidate) => candidate.name === match[1]);
  return command === undefined ? undefined : { command, args: (match[2] ?? '').trim() };
}
