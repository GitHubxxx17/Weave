/**
 * Built-in commands that Studio executes itself instead of expanding into a
 * prompt. The Server lists them in `GET /commands` so that one list holds every
 * command; only their metadata lives here, the execution stays in Studio.
 */
export interface BuiltinActionCommand {
  /** What the user types after the slash, and the action Studio runs. */
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** How the command takes arguments. */
  readonly argumentsHint: string;
}

export const builtinActionCommands: readonly BuiltinActionCommand[] = Object.freeze([
  Object.freeze({
    name: 'compact',
    title: '压缩上下文',
    description: '用模型摘要替换更早的对话，保留最近几轮',
    argumentsHint: '不需要参数',
  }),
  Object.freeze({
    name: 'status',
    title: '查看会话状态',
    description: '模型、权限、上下文占用、压缩与运行状态',
    argumentsHint: '不需要参数',
  }),
]);
