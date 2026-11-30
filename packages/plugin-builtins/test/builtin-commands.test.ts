import {
  commandArgumentsPlaceholder,
  commandsExtensionPoint,
  createPluginKernel,
  pluginCommandSchema,
  type PluginCommand,
} from '@weave/plugin';
import { describe, expect, it } from 'vitest';

import { builtinCommandsPlugin, reviewCommand, reviewCommandPrompt } from '../src/index.js';

/** The expansion rule Studio applies (`expandCommand`), restated here for the check below. */
function expand(command: PluginCommand, args: string): string {
  return command.prompt.split(commandArgumentsPlaceholder).join(args.trim()).trim();
}

describe('builtin commands plugin', () => {
  it('contributes /review through the ordinary commands extension point', async () => {
    const kernel = createPluginKernel();
    await kernel.register(builtinCommandsPlugin);
    const generation = await kernel.seal();
    const collected: PluginCommand[] = [];
    kernel.extensions.collect(commandsExtensionPoint, {
      addCommand: (command) => {
        collected.push(command);
      },
    });

    expect(collected.map((command) => command.name)).toEqual(['review']);
    expect(
      generation.plugins().map((info) => [info.manifest.id, info.contributed.commands]),
    ).toEqual([['builtin-commands', ['review']]]);
    await kernel.dispose();
  });

  it('declares a command that passes the plugin command schema', () => {
    expect(pluginCommandSchema.safeParse(reviewCommand).success).toBe(true);
    expect(reviewCommand.prompt.length).toBeLessThan(20_000);
  });

  it('asks for a read-only review of the Git changes with the four aspects', () => {
    expect(reviewCommandPrompt).toContain('只读');
    expect(reviewCommandPrompt).toContain('不要修改任何文件');
    expect(reviewCommandPrompt).toContain('git_status');
    expect(reviewCommandPrompt).toContain('git_diff');
    for (const aspect of ['正确性', '安全', '可维护性', '测试']) {
      expect(reviewCommandPrompt).toContain(`- ${aspect}：`);
    }
  });

  it('never tells the model to change files, commit or switch branches', () => {
    for (const tool of [
      'edit_file',
      'write_file',
      'git_commit',
      'git_create_branch',
      'git_switch_branch',
    ]) {
      expect(reviewCommandPrompt).not.toContain(tool);
    }
    expect(reviewCommandPrompt).toContain('不要提交、新建或切换分支');
  });

  it("puts the user's extra requirement where the placeholder is", () => {
    expect(expand(reviewCommand, '重点看并发问题')).toContain('额外要求（可为空）：重点看并发问题');
    expect(expand(reviewCommand, '')).toMatch(/额外要求（可为空）：$/);
    expect(expand(reviewCommand, '$& 保持原样')).toContain('：$& 保持原样');
  });
});
