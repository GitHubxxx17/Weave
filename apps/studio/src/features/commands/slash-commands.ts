import type { PickerCommand, SlashCommand } from './command-types.js';

/**
 * Slash commands are prompt templates plugins declare. These functions turn a
 * draft and a command into the text that is shown and sent; they run no plugin
 * code, so what the user sees in the composer is what goes to the model.
 */

/** Marks where, in a command's prompt, what the user typed after the command goes. */
export const argumentsPlaceholder = '$ARGUMENTS';

/** The most commands the picker lists at once. */
export const maxPickerCommands = 8;

/**
 * What the user has typed after the slash while still choosing a command, or
 * `undefined` once the draft is not a command being typed: it must start with
 * `/` and contain no whitespace yet.
 */
export function slashQuery(draft: string): string | undefined {
  return /^\/(\S*)$/.exec(draft)?.[1];
}

/**
 * The picker's entries. Each plugin command whose bare name is not enough shows
 * its qualified name: a name another plugin also uses, or one a built-in
 * reserves. Everything else shows the bare name.
 */
export function pickerCommands(commands: readonly SlashCommand[]): readonly PickerCommand[] {
  const shared = new Set<string>();
  const seen = new Set<string>();
  for (const command of commands) {
    if (command.source === 'builtin') continue;
    if (seen.has(command.name)) shared.add(command.name);
    seen.add(command.name);
  }
  return commands.map((command): PickerCommand => ({
    ...command,
    label:
      command.source !== 'builtin' && (command.shadowed === true || shared.has(command.name))
        ? command.qualifiedName
        : command.name,
  }));
}

/**
 * The commands that fit what was typed, best first: names that start with it,
 * then names or titles that contain it. A qualified name counts once the query contains a colon. An
 * empty query lists every command.
 */
export function matchCommands(
  commands: readonly PickerCommand[],
  query: string,
): readonly PickerCommand[] {
  const needle = query.toLowerCase();
  const starts = commands.filter(
    (command) =>
      command.name.startsWith(needle) ||
      (needle.includes(':') && command.qualifiedName.startsWith(needle)),
  );
  const contains = commands.filter(
    (command) =>
      !starts.includes(command) &&
      (command.name.includes(needle) || command.title.toLowerCase().includes(needle)),
  );
  const matched = [...starts, ...contains];
  // Built-ins are listed ahead of the others, each group keeping its order.
  return [
    ...matched.filter((command) => command.source === 'builtin'),
    ...matched.filter((command) => command.source !== 'builtin'),
  ].slice(0, maxPickerCommands);
}

/**
 * Puts a command into the composer: its prompt with the arguments marker
 * removed, and the caret where the arguments belong.
 */
export function insertCommand(command: SlashCommand): { text: string; caret: number } {
  const prompt = command.prompt ?? '';
  const index = prompt.indexOf(argumentsPlaceholder);
  const text = prompt.split(argumentsPlaceholder).join('');
  return { text, caret: index === -1 ? text.length : index };
}

/**
 * A command's prompt with `args` in place of the arguments marker. A prompt
 * without a marker takes the arguments after a blank line. The arguments are
 * placed as written, not interpreted: `$&` and the like stay literal.
 */
export function expandCommand(command: SlashCommand, args: string): string {
  const prompt = command.prompt ?? '';
  const trimmed = args.trim();
  if (prompt.includes(argumentsPlaceholder)) {
    return prompt.split(argumentsPlaceholder).join(trimmed);
  }
  return trimmed === '' ? prompt : `${prompt}\n\n${trimmed}`;
}

/** What a typed `/name arguments` stands for. */
export type CommandInvocation =
  | { readonly type: 'none' }
  | { readonly type: 'action'; readonly command: SlashCommand; readonly args: string }
  | { readonly type: 'prompt'; readonly command: SlashCommand; readonly args: string }
  /** An MCP prompt: Studio asks for its arguments and puts the returned text into the draft. */
  | { readonly type: 'mcp'; readonly command: SlashCommand; readonly args: string }
  /** Several plugins have a command of this name and the draft does not say which. */
  | {
      readonly type: 'ambiguous';
      readonly name: string;
      readonly candidates: readonly SlashCommand[];
    };

/**
 * Resolves a draft that starts with `/name`, optionally followed by whitespace
 * and arguments. A built-in of that name wins. Otherwise a qualified name
 * (`<pluginId>:<name>`) picks one command, and a bare name picks the only
 * plugin command with it; several of them are ambiguous. A plugin command that
 * a built-in reserves cannot be reached by its bare name. Anything else,
 * including a `/name` nobody lists, resolves to `none`.
 */
export function resolveInvocation(
  draft: string,
  commands: readonly SlashCommand[],
): CommandInvocation {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(draft.trim());
  if (match === null) return { type: 'none' };
  const token = match[1] ?? '';
  const args = (match[2] ?? '').trim();
  const found = (command: SlashCommand): CommandInvocation => ({
    type: command.kind === 'action' ? 'action' : command.source === 'mcp' ? 'mcp' : 'prompt',
    command,
    args,
  });
  const builtin = commands.find(
    (command) => command.source === 'builtin' && command.name === token,
  );
  if (builtin !== undefined) return found(builtin);
  const qualified = commands.find(
    (command) => command.source !== 'builtin' && command.qualifiedName === token,
  );
  if (qualified !== undefined) return found(qualified);
  const bare = commands.filter(
    (command) =>
      command.source !== 'builtin' && command.shadowed !== true && command.name === token,
  );
  if (bare.length === 1) return found(bare[0]!);
  return bare.length === 0
    ? { type: 'none' }
    : { type: 'ambiguous', name: token, candidates: bare };
}

/**
 * Expands a draft that invokes a known prompt command into the text to send.
 * Any other draft, including a `/name` nobody lists or one that is ambiguous,
 * is returned as it is.
 */
export function expandSlashCommand(draft: string, commands: readonly SlashCommand[]): string {
  const invocation = resolveInvocation(draft, commands);
  return invocation.type === 'prompt'
    ? expandCommand(invocation.command, invocation.args).trim()
    : draft;
}
