import {
  agentDefinitionSchema,
  agentIdSchema,
  type AgentDefinition,
  type AgentDefinitionInput,
} from '@weave/protocol';
import { agentTaskFactDigest } from '@weave/session';

/** Largest `.weave/agents/<id>.md` file read; bigger files are reported as invalid. */
export const maxAgentFileBytes = 64 * 1024;

/** Front-matter keys of a project Agent file; anything else is an error, never silently ignored. */
const knownKeys = new Set([
  'name',
  'display-name',
  'description',
  'tools',
  'provider',
  'model',
  'reasoning-effort',
]);

export class AgentDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentDefinitionError';
  }
}

/** Digest of the fields that change what a run does; the source of the definition is not part of it. */
export function agentDefinitionDigest(definition: AgentDefinition): string {
  return agentTaskFactDigest({
    id: definition.id,
    displayName: definition.displayName,
    description: definition.description,
    prompt: definition.prompt,
    ...(definition.tools === undefined ? {} : { tools: definition.tools }),
    ...(definition.provider === undefined ? {} : { provider: definition.provider }),
    ...(definition.model === undefined ? {} : { model: definition.model }),
    ...(definition.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: definition.reasoningEffort }),
  });
}

function unquote(value: string): string {
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
    const inner = value.slice(1, -1);
    return quote === '"' ? inner.replace(/\\(["\\])/g, '$1') : inner.replace(/''/g, "'");
  }
  return value;
}

function parseList(value: string): string[] {
  const text = value.trim();
  const inner = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
  return inner
    .split(',')
    .map((item) => unquote(item.trim()))
    .filter((item) => item !== '');
}

/**
 * Parses a project Agent file: a small front-matter block of `key: value` lines
 * (`tools` may also be a `- item` list) followed by the extra prompt text.
 *
 * Only the keys in {@link knownKeys} are accepted. A file with a mistyped key is
 * rejected rather than loaded with fewer limits than its author meant.
 */
export function parseAgentFile(text: string, fileId: string): AgentDefinition {
  if (Buffer.byteLength(text, 'utf8') > maxAgentFileBytes || text.includes('\0')) {
    throw new AgentDefinitionError('文件过大或含有非法字符');
  }
  const source = text.replace(/^\ufeff/, '').replace(/\r\n/g, '\n');
  const match = /^---\n(?:([\s\S]*?)\n)?---(?:\n|$)/.exec(source);
  if (match === null) throw new AgentDefinitionError('缺少以 --- 包围的前置块');
  const fields = new Map<string, string | string[]>();
  let listKey: string | undefined;
  for (const line of (match[1] ?? '').split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item !== null) {
      const current = listKey === undefined ? undefined : fields.get(listKey);
      if (!Array.isArray(current)) throw new AgentDefinitionError(`无法解析的行：${line.trim()}`);
      current.push(unquote(item[1]!.trim()));
      continue;
    }
    const pair = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (pair === null) throw new AgentDefinitionError(`无法解析的行：${line.trim()}`);
    const key = pair[1]!;
    if (!knownKeys.has(key)) throw new AgentDefinitionError(`未知字段：${key}`);
    if (fields.has(key)) throw new AgentDefinitionError(`字段重复：${key}`);
    const value = pair[2]!.trim();
    if (key === 'tools' && value === '') {
      fields.set(key, []);
      listKey = key;
    } else {
      fields.set(key, key === 'tools' ? parseList(value) : unquote(value));
      listKey = undefined;
    }
  }
  const scalar = (key: string): string | undefined => {
    const value = fields.get(key);
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const name = scalar('name') ?? fileId;
  if (name !== fileId) throw new AgentDefinitionError(`name 必须与文件名一致：${fileId}`);
  const tools = fields.get('tools');
  const parsed = agentDefinitionSchema.safeParse({
    id: name,
    displayName: scalar('display-name') ?? name,
    ...(scalar('description') === undefined ? {} : { description: scalar('description') }),
    prompt: source.slice(match[0].length).trim(),
    ...(Array.isArray(tools) ? { tools } : {}),
    ...(scalar('provider') === undefined ? {} : { provider: scalar('provider') }),
    ...(scalar('model') === undefined ? {} : { model: scalar('model') }),
    ...(scalar('reasoning-effort') === undefined
      ? {}
      : { reasoningEffort: scalar('reasoning-effort') }),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AgentDefinitionError(
      `${issue?.path.join('.') || 'definition'}：${issue?.message ?? '无效'}`,
    );
  }
  return parsed.data;
}

/** Whether a string is a usable Agent id (file name stem). */
export function isAgentId(value: string): boolean {
  return agentIdSchema.safeParse(value).success;
}

/** Validates a definition received over HTTP. */
export function validateAgentDefinition(input: AgentDefinitionInput): AgentDefinition {
  const parsed = agentDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AgentDefinitionError(
      `${issue?.path.join('.') || 'definition'}：${issue?.message ?? '无效'}`,
    );
  }
  return parsed.data;
}
