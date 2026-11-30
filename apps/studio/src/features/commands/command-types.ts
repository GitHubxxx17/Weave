import { z } from 'zod';

/**
 * One slash command as `GET /commands` lists it. Studio does not share types
 * with the Server, so this mirrors the contract in the unified slash-command
 * design (`docs/superpowers/specs/2026-11-30-unify-slash-commands-design.md`).
 */
export const commandSchema = z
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
    /** `prompt` expands into text for the model; `action` is run by Studio itself. */
    kind: z.enum(['prompt', 'action']),
    /** The plugin that contributed a plugin command. */
    pluginId: z.string().optional(),
    /** The prompt template of a prompt command; `$ARGUMENTS` marks where the arguments go. */
    prompt: z.string().optional(),
    /** A plugin or MCP command whose name a built-in reserves: only its qualified name reaches it. */
    shadowed: z.literal(true).optional(),
    /** An MCP prompt command: the service and prompt to run, and the arguments it declares. */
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
  .readonly();

export type SlashCommand = z.infer<typeof commandSchema>;

/** One entry of the picker: a listed command and the name the picker shows for it. */
export interface PickerCommand extends SlashCommand {
  /** What follows the slash in the list: the qualified name when the bare name is not enough. */
  readonly label: string;
}

export const commandListSchema = z.object({ commands: z.array(commandSchema) });
