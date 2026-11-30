import {
  commandArgumentsPlaceholder,
  commandsExtensionPoint,
  definePlugin,
  pluginApiVersion,
  type KernelPlugin,
  type PluginCommand,
} from '@weave/plugin';

/**
 * The prompt `/review` expands to. It names the read-only Git tools so the
 * model looks at the working tree instead of guessing, fixes the four review
 * aspects, and forbids changes: the Agent keeps its normal tools, so the
 * read-only rule is stated in the prompt and the user sees it in the composer
 * before sending.
 */
export const reviewCommandPrompt = [
  '请审查当前工作区的 Git 改动。这是只读审查：不要修改任何文件，不要提交、新建或切换分支，也不要运行会改动文件或仓库的命令。',
  '',
  '步骤：',
  '1. 调用 git_status 查看分支、改动文件和未跟踪文件。如果它报告项目文件夹不是 Git 仓库，直接告诉我，不要继续。',
  '2. 调用 git_diff 查看工作区改动；有已暂存的改动时再用 staged=true 看一次。改动很多时先用 stat=true 看概览，再按路径逐个查看。',
  '3. 需要上下文时用 read_file、grep 阅读相关代码；未跟踪的新文件用 read_file 读取。',
  '',
  '按下面四个方面给出审查意见：',
  '- 正确性：逻辑错误、边界条件、错误处理，与现有代码约定是否一致；',
  '- 安全：输入校验、注入、密钥泄露、权限与路径边界；',
  '- 可维护性：命名、重复、复杂度，改动是否超出本次目的；',
  '- 测试：改动是否有对应测试，缺哪些用例。',
  '',
  '每条意见写明文件和位置、问题和建议，按严重程度排序。某个方面没有问题就写“未发现问题”。最后用一句话给出总体结论。',
  '',
  `额外要求（可为空）：${commandArgumentsPlaceholder}`,
].join('\n');

/** The id of the builtin plugin whose commands are Weave's own, so their names are reserved. */
export const builtinCommandsId = 'builtin-commands';

/** `/review`: ask the Agent to review the uncommitted Git changes, read-only. */
export const reviewCommand: PluginCommand = Object.freeze({
  name: 'review',
  title: '审查当前改动',
  description:
    '用 Git 工具查看工作区改动，按正确性、安全、可维护性、测试给出审查意见，不修改文件。',
  prompt: reviewCommandPrompt,
});

/**
 * Builtin plugin that contributes Weave's own slash commands through the
 * ordinary `weave.commands` extension point, so they are listed by
 * `GET /commands` and expanded by Studio like any plugin command.
 */
export const builtinCommandsPlugin: KernelPlugin = definePlugin({
  manifest: {
    id: builtinCommandsId,
    name: 'Builtin Commands',
    version: '1.0.0',
    apiVersion: pluginApiVersion,
    capabilities: ['command'],
  },
  setup(env) {
    env.contribute(commandsExtensionPoint, (api) => {
      api.addCommand(reviewCommand);
    });
  },
});
