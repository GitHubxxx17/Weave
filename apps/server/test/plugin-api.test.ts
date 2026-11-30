import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  commandsExtensionPoint,
  definePlugin,
  promptSectionsExtensionPoint,
  toolResultHook,
  toolsExtensionPoint,
  type KernelPlugin,
  type WeavePlugin,
} from '@weave/plugin';
import { reviewCommand } from '@weave/plugin-builtins';
import { createApp } from '../src/app.js';
import { commandListResponseSchema, pluginListResponseSchema } from '../src/plugin-catalog.js';
import {
  createServerAgentRunner,
  createServerRuntime,
  disposeServerPlugins,
  listServerCommands,
  listServerPlugins,
  registerServerPlugins,
} from '../src/runtime.js';

const echoPlugin: WeavePlugin = {
  manifest: {
    id: 'server-echo',
    name: 'Server Echo',
    version: '1.2.3',
    apiVersion: '1.0.0',
    description: '回显文本',
    capabilities: ['tool'],
  },
  setup(context) {
    context.registerTool({
      name: 'echo',
      description: '回显文本',
      parameters: { type: 'object', properties: {} },
      inputSchema: z.object({}),
      execute: () => 'echo',
    });
  },
};

const noteKernelPlugin: KernelPlugin = definePlugin({
  manifest: {
    id: 'note-kernel',
    name: 'Note Kernel',
    version: '0.4.0',
    apiVersion: '1.0.0',
    capabilities: ['tool', 'prompt', 'event', 'command'],
    host: 'mcp',
    contributes: {
      tools: ['note'],
      promptSections: ['note-style'],
      events: ['note-kernel/note-added'],
      commands: ['summarize'],
      hooks: ['weave.tools.result'],
    },
    permissions: ['workspace:read'],
  },
  setup(env) {
    env.defineEvent('note-added', { schema: z.object({ text: z.string() }) });
    env.onHook(toolResultHook, () => undefined);
    env.contribute(commandsExtensionPoint, (api) =>
      api.addCommand({
        name: 'summarize',
        title: '总结要点',
        description: '把当前内容总结成要点',
        prompt: '请把下面的内容总结成要点：\n$ARGUMENTS',
      }),
    );
    env.contribute(toolsExtensionPoint, (api) =>
      api.addTool({
        name: 'note',
        description: '记笔记',
        parameters: { type: 'object', properties: {} },
        inputSchema: z.object({}),
        execute: () => 'noted',
      }),
    );
    env.contribute(promptSectionsExtensionPoint, (api) =>
      api.addSection({ id: 'note-style', order: 5, text: '记笔记时保持简短。' }),
    );
  },
});

async function getPlugins(runtime: ReturnType<typeof createServerRuntime>) {
  const response = await createApp(runtime, {
    pluginCatalog: () => listServerPlugins(runtime),
  }).request('/plugins');
  expect(response.status).toBe(200);
  return pluginListResponseSchema.parse(await response.json()).plugins;
}

describe('GET /plugins', () => {
  it('lists nothing when the app has no catalog', async () => {
    const runtime = createServerRuntime();

    const response = await createApp(runtime).request('/plugins');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ plugins: [] });
  });

  it('lists nothing before an Agent Runner exists', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      expect(await getPlugins(runtime)).toEqual([]);
    } finally {
      await runtime.stop();
    }
  });

  it('lists builtin, registered and kernel plugins in registration order with their origin', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await registerServerPlugins(runtime, [echoPlugin]);
      await createServerAgentRunner(runtime, { kernelPlugins: [noteKernelPlugin] });

      const plugins = await getPlugins(runtime);

      expect(plugins.map((plugin) => [plugin.id, plugin.origin])).toEqual([
        ['tool-registry', 'builtin'],
        ['provider-registry', 'builtin'],
        ['event-registry', 'builtin'],
        ['host-services', 'builtin'],
        ['builtin-commands', 'builtin'],
        ['server-echo', 'registered'],
        ['server-tool-host', 'builtin'],
        ['note-kernel', 'kernel'],
      ]);
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });

  it('reports the manifest of a plugin and what it actually provides', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await registerServerPlugins(runtime, [echoPlugin]);
      await createServerAgentRunner(runtime, { kernelPlugins: [noteKernelPlugin] });

      const byId = new Map((await getPlugins(runtime)).map((plugin) => [plugin.id, plugin]));

      expect(byId.get('server-echo')).toEqual({
        id: 'server-echo',
        name: 'Server Echo',
        version: '1.2.3',
        description: '回显文本',
        origin: 'registered',
        state: 'loaded',
        host: 'in-process',
        capabilities: ['tool'],
        provides: {
          tools: ['echo'],
          providers: [],
          promptSections: [],
          events: [],
          commands: [],
          hooks: [],
          services: [],
          skills: [],
          panels: [],
        },
      });
      expect(byId.get('note-kernel')).toEqual({
        id: 'note-kernel',
        name: 'Note Kernel',
        version: '0.4.0',
        origin: 'kernel',
        state: 'loaded',
        host: 'mcp',
        capabilities: ['tool', 'prompt', 'event', 'command'],
        contributes: {
          tools: ['note'],
          promptSections: ['note-style'],
          events: ['note-kernel/note-added'],
          commands: ['summarize'],
          hooks: ['weave.tools.result'],
        },
        permissions: ['workspace:read'],
        provides: {
          tools: ['note'],
          providers: [],
          promptSections: ['note-style'],
          events: ['note-kernel/note-added'],
          commands: ['summarize'],
          hooks: ['weave.tools.result'],
          services: [],
          skills: [],
          panels: [],
        },
      });
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });

  it('reports the services and tools of the server builtins', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await createServerAgentRunner(runtime);

      const byId = new Map((await getPlugins(runtime)).map((plugin) => [plugin.id, plugin]));

      expect(byId.get('tool-registry')?.provides.services).toEqual(['weave.tools.registry']);
      expect(byId.get('provider-registry')?.provides.services).toEqual(['weave.llm.registry']);
      expect(byId.get('event-registry')?.provides.services).toEqual([
        'weave.session.plugin-events',
      ]);
      expect(byId.get('host-services')).toMatchObject({
        contributes: { services: ['weave.approval.broker', 'weave.session.store'] },
        provides: { services: ['weave.approval.broker', 'weave.session.store'] },
      });
      expect(byId.get('server-tool-host')?.provides).toMatchObject({
        tools: ['recall', 'update_plan', 'read_skill', 'read_skill_resource'],
        services: ['weave.tools.pipeline'],
      });
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });
});

describe('GET /commands', () => {
  const commandPlugin = (id: string, names: readonly string[]): KernelPlugin =>
    definePlugin({
      manifest: {
        id,
        name: id,
        version: '1.0.0',
        apiVersion: '1.0.0',
        capabilities: ['command'],
      },
      setup(env) {
        env.contribute(commandsExtensionPoint, (api) => {
          for (const name of names) {
            api.addCommand({
              name,
              title: `Command ${name}`,
              prompt: `Do ${name} for ${id}: $ARGUMENTS`,
            });
          }
        });
      },
    });

  async function getCommands(runtime: ReturnType<typeof createServerRuntime>) {
    const response = await createApp(runtime, {
      commandCatalog: () => listServerCommands(runtime),
    }).request('/commands');
    expect(response.status).toBe(200);
    return commandListResponseSchema.parse(await response.json()).commands;
  }

  it('lists nothing when the app has no catalog', async () => {
    const runtime = createServerRuntime();

    const response = await createApp(runtime).request('/commands');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ commands: [] });
  });

  it('lists nothing before an Agent Runner exists', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      expect(await getCommands(runtime)).toEqual([]);
    } finally {
      await runtime.stop();
    }
  });

  it('lists built-in actions, /review, then every plugin command in registration order', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await createServerAgentRunner(runtime, {
        kernelPlugins: [noteKernelPlugin, commandPlugin('review-kit', ['inspect', 'explain'])],
      });

      expect(await getCommands(runtime)).toEqual([
        {
          name: 'compact',
          qualifiedName: 'compact',
          title: '压缩上下文',
          description: '用模型摘要替换更早的对话，保留最近几轮',
          argumentsHint: '不需要参数',
          source: 'builtin',
          kind: 'action',
        },
        {
          name: 'status',
          qualifiedName: 'status',
          title: '查看会话状态',
          description: '模型、权限、上下文占用、压缩与运行状态',
          argumentsHint: '不需要参数',
          source: 'builtin',
          kind: 'action',
        },
        { ...reviewCommand, qualifiedName: 'review', source: 'builtin', kind: 'prompt' },
        {
          name: 'summarize',
          qualifiedName: 'note-kernel:summarize',
          title: '总结要点',
          description: '把当前内容总结成要点',
          prompt: '请把下面的内容总结成要点：\n$ARGUMENTS',
          source: 'plugin',
          kind: 'prompt',
          pluginId: 'note-kernel',
        },
        {
          name: 'inspect',
          qualifiedName: 'review-kit:inspect',
          title: 'Command inspect',
          prompt: 'Do inspect for review-kit: $ARGUMENTS',
          source: 'plugin',
          kind: 'prompt',
          pluginId: 'review-kit',
        },
        {
          name: 'explain',
          qualifiedName: 'review-kit:explain',
          title: 'Command explain',
          prompt: 'Do explain for review-kit: $ARGUMENTS',
          source: 'plugin',
          kind: 'prompt',
          pluginId: 'review-kit',
        },
      ]);
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });

  it('loads two plugins that share a command name and keeps each with its own plugin', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await createServerAgentRunner(runtime, {
        kernelPlugins: [
          commandPlugin('first-kit', ['inspect']),
          commandPlugin('second-kit', ['explain', 'inspect']),
        ],
      });

      const plugin = (await getCommands(runtime)).filter((command) => command.source === 'plugin');
      expect(plugin.map((command) => command.qualifiedName)).toEqual([
        'first-kit:inspect',
        'second-kit:explain',
        'second-kit:inspect',
      ]);
      expect(plugin.map((command) => command.prompt)).toEqual([
        'Do inspect for first-kit: $ARGUMENTS',
        'Do explain for second-kit: $ARGUMENTS',
        'Do inspect for second-kit: $ARGUMENTS',
      ]);
      expect(plugin.every((command) => command.shadowed === undefined)).toBe(true);
      const runner = listServerPlugins(runtime);
      expect(runner.find((item) => item.id === 'second-kit')?.provides.commands).toEqual([
        'explain',
        'inspect',
      ]);
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });

  it.each(['review', 'compact', 'status'])(
    'loads a plugin command named like the reserved /%s and flags it as shadowed',
    async (reserved) => {
      const runtime = createServerRuntime();
      await runtime.start();

      try {
        await createServerAgentRunner(runtime, {
          kernelPlugins: [commandPlugin('mine', [reserved, 'other'])],
        });

        const commands = await getCommands(runtime);
        expect(commands.filter((command) => command.name === reserved)).toEqual([
          expect.objectContaining({ source: 'builtin', qualifiedName: reserved }),
          expect.objectContaining({
            source: 'plugin',
            pluginId: 'mine',
            qualifiedName: `mine:${reserved}`,
            shadowed: true,
          }),
        ]);
        expect(
          commands.find((command) => command.qualifiedName === 'mine:other'),
        ).not.toHaveProperty('shadowed');
        expect(listServerPlugins(runtime).find((item) => item.id === 'mine')).toMatchObject({
          shadowedCommands: [reserved],
        });
        expect(
          listServerPlugins(runtime).find((item) => item.id === 'builtin-commands'),
        ).not.toHaveProperty('shadowedCommands');
      } finally {
        await disposeServerPlugins(runtime);
        await runtime.stop();
      }
    },
  );

  it('serves /review as a read-only prompt that names the Git tools and the four aspects', async () => {
    const runtime = createServerRuntime();
    await runtime.start();

    try {
      await createServerAgentRunner(runtime);
      const review = (await getCommands(runtime)).find((command) => command.name === 'review');

      expect(review).toMatchObject({ name: 'review', source: 'builtin', kind: 'prompt' });
      expect(review).not.toHaveProperty('pluginId');
      expect(review!.prompt).toContain('git_status');
      expect(review!.prompt).toContain('git_diff');
      expect(review!.prompt).toContain('不要修改任何文件');
      for (const aspect of ['正确性', '安全', '可维护性', '测试']) {
        expect(review!.prompt).toContain(aspect);
      }
      expect(review!.prompt).toContain('$ARGUMENTS');
    } finally {
      await disposeServerPlugins(runtime);
      await runtime.stop();
    }
  });
});
