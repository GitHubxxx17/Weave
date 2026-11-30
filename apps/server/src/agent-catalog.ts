import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  agentAllowsTool,
  agentIdSchema,
  type AgentDefinition,
  type AgentList,
  type AgentRef,
  type AgentSummary,
} from '@weave/protocol';
import {
  AgentDefinitionError,
  agentDefinitionDigest,
  maxAgentFileBytes,
  parseAgentFile,
} from './agent-definition.js';
import type { AgentStore } from './agent-store.js';

/** Project Agent files read from one folder; more are ignored and reported. */
export const maxProjectAgentFiles = 50;
const projectAgentsDirectory = path.join('.weave', 'agents');

/** An Agent as the Runner applies it: the definition, where it came from and its digest. */
export interface ResolvedAgent {
  readonly summary: AgentSummary;
  readonly definition: AgentDefinition;
  readonly ref: AgentRef & { readonly digest: string };
  readonly allowTool: (name: string) => boolean;
}

export interface AgentCatalog {
  /** User-level definitions merged with the project's `.weave/agents/*.md`. */
  list(folder: string | undefined): Promise<AgentList>;
  /** The Agent a run applies, or `undefined` when the id is unknown. */
  resolve(folder: string | undefined, id: string): Promise<ResolvedAgent | undefined>;
}

interface ProjectAgents {
  readonly agents: readonly { readonly definition: AgentDefinition; readonly path: string }[];
  readonly invalid: readonly { readonly path: string; readonly message: string }[];
}

/** Reads one Agent file; it must stay inside the Agents directory (no symlink escape). */
async function readAgentFile(directory: string, name: string): Promise<string> {
  const target = await realpath(path.join(directory, name));
  const relative = path.relative(directory, target);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new AgentDefinitionError('文件位于 .weave/agents 之外');
  }
  const metadata = await stat(target);
  if (!metadata.isFile()) throw new AgentDefinitionError('不是普通文件');
  if (metadata.size > maxAgentFileBytes) throw new AgentDefinitionError('文件过大');
  const handle = await open(target, 'r');
  try {
    const buffer = Buffer.alloc(metadata.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function readProjectAgents(folder: string): Promise<ProjectAgents> {
  let directory: string;
  try {
    const root = await realpath(folder);
    directory = await realpath(path.join(root, projectAgentsDirectory));
    const relative = path.relative(root, directory);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return { agents: [], invalid: [] };
  } catch {
    return { agents: [], invalid: [] };
  }
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith('.md')).sort();
  } catch {
    return { agents: [], invalid: [] };
  }
  const agents: { definition: AgentDefinition; path: string }[] = [];
  const invalid: { path: string; message: string }[] = [];
  for (const name of names.slice(0, maxProjectAgentFiles)) {
    const relativePath = path.posix.join('.weave', 'agents', name);
    const id = name.slice(0, -3);
    try {
      if (!agentIdSchema.safeParse(id).success) {
        throw new AgentDefinitionError('文件名不是合法的 Agent id（小写字母、数字和连字符）');
      }
      agents.push({
        definition: parseAgentFile(await readAgentFile(directory, name), id),
        path: relativePath,
      });
    } catch (error: unknown) {
      invalid.push({
        path: relativePath,
        message: error instanceof AgentDefinitionError ? error.message : '无法读取文件',
      });
    }
  }
  if (names.length > maxProjectAgentFiles) {
    invalid.push({
      path: path.posix.join('.weave', 'agents'),
      message: `只读取前 ${maxProjectAgentFiles} 个文件`,
    });
  }
  return { agents, invalid };
}

function summarize(
  definition: AgentDefinition,
  source: AgentSummary['source'],
  extra: { readonly path?: string; readonly overridesUser?: boolean },
): AgentSummary {
  return {
    id: definition.id,
    displayName: definition.displayName,
    description: definition.description,
    prompt: definition.prompt,
    ...(definition.tools === undefined ? {} : { tools: [...definition.tools] }),
    ...(definition.provider === undefined ? {} : { provider: definition.provider }),
    ...(definition.model === undefined ? {} : { model: definition.model }),
    ...(definition.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: definition.reasoningEffort }),
    source,
    ...(extra.path === undefined ? {} : { path: extra.path }),
    digest: agentDefinitionDigest(definition),
    ...(extra.overridesUser === true ? { overridesUser: true } : {}),
  };
}

export function createAgentCatalog(options: { readonly store: AgentStore }): AgentCatalog {
  async function load(
    folder: string | undefined,
  ): Promise<{ list: AgentList; definitions: Map<string, AgentDefinition> }> {
    const definitions = new Map<string, AgentDefinition>();
    const summaries = new Map<string, AgentSummary>();
    for (const definition of options.store.list()) {
      definitions.set(definition.id, definition);
      summaries.set(definition.id, summarize(definition, 'user', {}));
    }
    const project =
      folder === undefined ? { agents: [], invalid: [] } : await readProjectAgents(folder);
    for (const { definition, path: filePath } of project.agents) {
      // A project file wins over a user definition of the same id; the summary says so.
      definitions.set(definition.id, definition);
      summaries.set(
        definition.id,
        summarize(definition, 'project', {
          path: filePath,
          overridesUser: summaries.get(definition.id)?.source === 'user',
        }),
      );
    }
    return {
      list: {
        agents: [...summaries.values()].sort((a, b) => a.id.localeCompare(b.id)),
        invalid: [...project.invalid],
      },
      definitions,
    };
  }

  return {
    async list(folder) {
      return (await load(folder)).list;
    },
    async resolve(folder, id) {
      const { list, definitions } = await load(folder);
      const summary = list.agents.find((agent) => agent.id === id);
      const definition = definitions.get(id);
      if (summary === undefined || definition === undefined) return undefined;
      return {
        summary,
        definition,
        ref: { id, digest: summary.digest },
        allowTool: (name) => agentAllowsTool(definition.tools, name),
      };
    },
  };
}
