import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { agentIdSchema } from '@weave/protocol';
import type { ProjectStore } from '@weave/workspace';
import type { AgentCatalog } from './agent-catalog.js';
import { AgentDefinitionError, validateAgentDefinition } from './agent-definition.js';
import { AgentStoreError, type AgentStore } from './agent-store.js';
import { isLoopbackAddress } from './storage-api.js';

/** Dependencies of the custom Agent routes. */
export interface AgentAppOptions {
  readonly agentStore?: AgentStore | undefined;
  readonly agentCatalog?: AgentCatalog | undefined;
  readonly projectStore?: ProjectStore | undefined;
  /** Tools of the current Generation, offered as whitelist choices in Settings. */
  readonly agentTools?:
    | (() => readonly {
        readonly name: string;
        readonly description: string;
        readonly readOnly: boolean;
      }[])
    | undefined;
  /** Test seam: resolves the peer address of a request. Defaults to the Node connection info. */
  readonly agentRemoteAddress?: ((context: Context) => string | undefined) | undefined;
}

type ErrorStatus = 400 | 403 | 404 | 409 | 500 | 503;

function jsonError(context: Context, status: ErrorStatus, code: string, message: string) {
  return context.json({ error: { code, message } }, status);
}

function nodeRemoteAddress(context: Context): string | undefined {
  try {
    return getConnInfo(context).remote.address;
  } catch {
    return undefined;
  }
}

function mapError(context: Context, error: unknown): Response {
  if (error instanceof AgentDefinitionError)
    return jsonError(context, 400, 'agent-invalid', error.message);
  if (error instanceof AgentStoreError)
    return jsonError(context, error.code === 'agent-exists' ? 409 : 404, error.code, error.message);
  return jsonError(context, 500, 'server-internal-error', 'Server request failed');
}

async function readBody(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    throw new AgentDefinitionError('请求体必须是有效 JSON');
  }
}

/**
 * Mounts the custom Agent routes.
 *
 * `GET /agents` is read-only. Writes change what the model may do for every
 * Session, so they are refused unless the peer is on this computer, even when the
 * Server listens on the LAN with a valid access token. The global local-request
 * guard still runs first and rejects forged `Host`/`Origin` and non-JSON bodies.
 */
export function registerAgentRoutes(app: Hono, options: AgentAppOptions): void {
  const remoteAddress = options.agentRemoteAddress ?? nodeRemoteAddress;

  function services(context: Context) {
    context.header('Cache-Control', 'no-store');
    if (options.agentStore === undefined || options.agentCatalog === undefined) {
      return jsonError(context, 503, 'agent-unavailable', 'Agent 服务不可用');
    }
    return { store: options.agentStore, catalog: options.agentCatalog };
  }
  function requireLocal(context: Context): Response | undefined {
    if (!isLoopbackAddress(remoteAddress(context))) {
      return jsonError(context, 403, 'agent-local-only', 'Agent 只能在运行 Weave 的这台电脑上修改');
    }
    return undefined;
  }

  app.get('/agents', async (context) => {
    const found = services(context);
    if (found instanceof Response) return found;
    try {
      const query = new URL(context.req.url).searchParams;
      const projectId = query.get('projectId');
      let folder: string | undefined;
      if (projectId !== null) {
        const project = await options.projectStore?.getProject(projectId);
        if (project === undefined)
          return jsonError(context, 404, 'workspace-project-not-found', '项目不存在');
        folder = project.folderPath;
      }
      return context.json(await found.catalog.list(folder));
    } catch (error) {
      return mapError(context, error);
    }
  });

  app.get('/agents/tools', (context) => {
    context.header('Cache-Control', 'no-store');
    if (options.agentTools === undefined)
      return jsonError(context, 503, 'agent-unavailable', 'Agent 服务不可用');
    const tools = options
      .agentTools()
      .map(({ name, description, readOnly }) => ({ name, description, readOnly }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return context.json({ tools });
  });

  app.post('/settings/agents', async (context) => {
    const found = services(context);
    if (found instanceof Response) return found;
    const denied = requireLocal(context);
    if (denied !== undefined) return denied;
    try {
      const definition = validateAgentDefinition((await readBody(context)) as never);
      found.store.create(definition);
      return context.json({ agent: definition }, 201);
    } catch (error) {
      return mapError(context, error);
    }
  });

  app.put('/settings/agents/:agentId', async (context) => {
    const found = services(context);
    if (found instanceof Response) return found;
    const denied = requireLocal(context);
    if (denied !== undefined) return denied;
    try {
      const id = agentIdSchema.safeParse(context.req.param('agentId'));
      if (!id.success) throw new AgentDefinitionError('Agent id 无效');
      const body = z.record(z.string(), z.unknown()).safeParse(await readBody(context));
      if (!body.success) throw new AgentDefinitionError('请求体必须是对象');
      if (body.data.id !== undefined && body.data.id !== id.data)
        throw new AgentDefinitionError('请求体的 id 与路径不一致');
      const definition = validateAgentDefinition({ ...body.data, id: id.data } as never);
      found.store.update(definition);
      return context.json({ agent: definition });
    } catch (error) {
      return mapError(context, error);
    }
  });

  app.delete('/settings/agents/:agentId', (context) => {
    const found = services(context);
    if (found instanceof Response) return found;
    const denied = requireLocal(context);
    if (denied !== undefined) return denied;
    try {
      const id = agentIdSchema.safeParse(context.req.param('agentId'));
      if (!id.success) throw new AgentDefinitionError('Agent id 无效');
      found.store.remove(id.data);
      return new Response(null, { status: 204 });
    } catch (error) {
      return mapError(context, error);
    }
  });
}
