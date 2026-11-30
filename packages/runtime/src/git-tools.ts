import { z } from 'zod';
import {
  assertWorkspaceSource,
  checkSignal,
  resolveLexicalPath,
  resolvePolicy,
  resolveRealRoot,
  toPosixPath,
} from './workspace-access.js';
import type { WorkspaceSource } from './workspace-file-types.js';
import { cachedLoginShellEnvironment, defaultCommandShell } from './shell-environment.js';
import {
  GitOperationError,
  commitGit,
  createGitBranch,
  defaultGitLogLimit,
  gitEntryCode,
  formatGitStatus,
  maxGitLogLimit,
  normalizeGitPaths,
  readGitDiff,
  readGitLog,
  readGitStatus,
  switchGitBranch,
  validateBranchName,
  validateCommitMessage,
  assertGitRepository,
  type GitRunOptions,
  type GitStatusEntry,
} from './git-operations.js';
import type { ToolDefinition, ToolExecutionContext } from './tool-types.js';

/** Options for {@link createGitTools}. */
export type GitToolOptions = WorkspaceSource & {
  /**
   * Base environment before filtering. Defaults to the environment of an
   * interactive login shell, resolved once (the same source as `run_command`).
   */
  readonly environment?: (() => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>) | undefined;
  readonly timeoutMs?: number | undefined;
  readonly hookTimeoutMs?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
};

const pathsSchema = z.array(z.string().min(1).max(1000)).min(1).max(200);

export type GitStatusInput = Record<string, never>;
export interface GitDiffInput {
  readonly staged?: boolean | undefined;
  readonly stat?: boolean | undefined;
  readonly paths?: readonly string[] | undefined;
}
export interface GitLogInput {
  readonly limit?: number | undefined;
  readonly paths?: readonly string[] | undefined;
}
export interface GitCommitToolInput {
  readonly message: string;
  readonly paths?: readonly string[] | undefined;
}
export interface GitCreateBranchInput {
  readonly name: string;
}
export interface GitSwitchBranchInput {
  readonly name: string;
}

export const gitStatusInputSchema: z.ZodType<GitStatusInput> = z.object({}).strict();
export const gitDiffInputSchema: z.ZodType<GitDiffInput> = z
  .object({
    staged: z.boolean().optional(),
    stat: z.boolean().optional(),
    paths: pathsSchema.optional(),
  })
  .strict();
export const gitLogInputSchema: z.ZodType<GitLogInput> = z
  .object({
    limit: z.number().int().min(1).max(maxGitLogLimit).optional(),
    paths: pathsSchema.optional(),
  })
  .strict();
export const gitCommitInputSchema: z.ZodType<GitCommitToolInput> = z
  .object({
    message: z.string().min(1).max(10_000),
    paths: pathsSchema.optional(),
  })
  .strict();
export const gitBranchInputSchema: z.ZodType<GitCreateBranchInput> = z
  .object({ name: z.string().min(1).max(200) })
  .strict();

/** The six Git tools created for one Workspace source. */
export interface GitTools {
  readonly gitStatus: ToolDefinition<GitStatusInput, string>;
  readonly gitDiff: ToolDefinition<GitDiffInput, string>;
  readonly gitLog: ToolDefinition<GitLogInput, string>;
  readonly gitCommit: ToolDefinition<GitCommitToolInput, string>;
  readonly gitCreateBranch: ToolDefinition<GitCreateBranchInput, string>;
  readonly gitSwitchBranch: ToolDefinition<GitSwitchBranchInput, string>;
}

const pathsDescription =
  'Paths relative to the project folder (files or directories). Must not start with "-".';

const hookNote =
  'Git hooks of the repository run during this operation, which is the same as running arbitrary ' +
  "code, so it always needs the user's Approval in ask and trust modes (only yolo skips it).";

/** Max files listed on an Approval card. */
const maxApprovalFiles = 100;

/**
 * Creates the Agent Git tools: three read-only (`git_status`, `git_diff`,
 * `git_log`) and three that change the repository and ask for Approval in both
 * `ask` and `trust` modes (`git_commit`, `git_create_branch`,
 * `git_switch_branch`). Push, reset, rebase, branch deletion, `--amend`,
 * `--no-verify` and configuration changes are not available.
 */
export function createGitTools(options: GitToolOptions): GitTools {
  assertWorkspaceSource(options);
  const environment =
    options.environment ?? (() => cachedLoginShellEnvironment(defaultCommandShell()));

  async function runOptions(context: ToolExecutionContext): Promise<{
    readonly git: GitRunOptions;
    readonly root: string;
  }> {
    checkSignal(context);
    const workspace = await resolvePolicy(options, context);
    const root = await resolveRealRoot(workspace.root);
    return {
      root,
      git: {
        cwd: root,
        environment,
        signal: context.signal,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: options.hookTimeoutMs }),
        ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
      },
    };
  }

  /** Maps model-given paths to validated project-relative paths inside the Workspace. */
  async function relativePaths(
    paths: readonly string[] | undefined,
    context: ToolExecutionContext,
  ): Promise<readonly string[] | undefined> {
    if (paths === undefined) {
      return undefined;
    }
    for (const raw of paths) {
      if (raw.startsWith('-')) {
        throw new GitOperationError('git-invalid-argument', `路径不能以 - 开头：${raw}`);
      }
    }
    const workspace = await resolvePolicy(options, context);
    const mapped = paths.map((raw) => {
      let resolved;
      try {
        resolved = resolveLexicalPath(workspace, raw, 'read');
      } catch {
        throw new GitOperationError('git-invalid-argument', `路径在项目文件夹之外：${raw}`);
      }
      const relative = toPosixPath(resolved.relativePath);
      if (relative === '' || relative === '.') {
        throw new GitOperationError('git-invalid-argument', '请列出具体文件，不要使用 "."');
      }
      return relative;
    });
    return normalizeGitPaths(mapped);
  }

  const gitStatus: ToolDefinition<GitStatusInput, string> = {
    name: 'git_status',
    description:
      'Show the Git branch, its upstream with ahead/behind counts, and the changed files of the ' +
      'project folder. Read-only. Fails when the folder is not a Git repository.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    inputSchema: gitStatusInputSchema,
    readOnly: true,
    execute: async (_input, context) => {
      const { git } = await runOptions(context);
      return formatGitStatus(await readGitStatus(git));
    },
  };

  const gitDiff: ToolDefinition<GitDiffInput, string> = {
    name: 'git_diff',
    description:
      'Show the unified diff of uncommitted changes: the working tree by default, or the staged ' +
      'changes with staged=true. Use stat=true for a summary of changed files only. Untracked ' +
      'files are not part of the diff; git_status lists them. Read-only; long output is truncated.',
    parameters: {
      type: 'object',
      properties: {
        staged: {
          type: 'boolean',
          description: 'Diff the staging area instead of the working tree',
        },
        stat: { type: 'boolean', description: 'Only show per-file change counts' },
        paths: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          description: pathsDescription,
        },
      },
      additionalProperties: false,
    },
    inputSchema: gitDiffInputSchema,
    readOnly: true,
    execute: async (input, context) => {
      const { git } = await runOptions(context);
      const paths = await relativePaths(input.paths, context);
      return readGitDiff(git, { staged: input.staged, stat: input.stat, paths });
    },
  };

  const gitLog: ToolDefinition<GitLogInput, string> = {
    name: 'git_log',
    description:
      `Show recent commits (default ${defaultGitLogLimit}, at most ${maxGitLogLimit}), one per ` +
      'line: short id, date, author, subject. Optionally limit to paths. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: maxGitLogLimit },
        paths: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          description: pathsDescription,
        },
      },
      additionalProperties: false,
    },
    inputSchema: gitLogInputSchema,
    readOnly: true,
    execute: async (input, context) => {
      const { git } = await runOptions(context);
      const paths = await relativePaths(input.paths, context);
      return readGitLog(git, { limit: input.limit, paths });
    },
  };

  const gitCommit: ToolDefinition<GitCommitToolInput, string> = {
    name: 'git_commit',
    description:
      'Create a Git commit with the given message. With paths, only those paths are staged and ' +
      'committed; without paths, all changes in the project folder are staged and committed. ' +
      `${hookNote} Not supported: --amend, --no-verify, push, reset, rebase.`,
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 1, maxLength: 10_000 },
        paths: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          description: pathsDescription,
        },
      },
      required: ['message'],
      additionalProperties: false,
    },
    inputSchema: gitCommitInputSchema,
    approval: {
      operation: 'git.commit',
      risk: 'high',
      summarize: async (input, context) => {
        const { git } = await runOptions(context);
        const message = validateCommitMessage(input.message);
        const paths = await relativePaths(input.paths, context);
        await assertGitRepository(git);
        const status = await readGitStatus(git, paths);
        const entries: readonly GitStatusEntry[] = status.entries;
        return {
          summary: `提交 ${entries.length} 个文件：${message.split('\n')[0]?.slice(0, 80) ?? ''}`,
          inputSummary: {
            message,
            branch: status.branch,
            allChanges: paths === undefined,
            files: entries.slice(0, maxApprovalFiles).map((entry) => ({
              path: entry.path,
              status: gitEntryCode(entry),
            })),
            fileCount: entries.length,
            filesTruncated: entries.length > maxApprovalFiles,
            runsHooks: true,
          },
        };
      },
    },
    execute: async (input, context) => {
      const { git } = await runOptions(context);
      const paths = await relativePaths(input.paths, context);
      const result = await commitGit(git, { message: input.message, paths });
      return `已提交 ${result.commit}（${result.branch ?? '分离的 HEAD'}）：${result.summary}`;
    },
  };

  const branchParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Branch name, for example feat/login. Must not start with "-".',
      },
    },
    required: ['name'],
    additionalProperties: false,
  } as const;

  const gitCreateBranch: ToolDefinition<GitCreateBranchInput, string> = {
    name: 'git_create_branch',
    description:
      'Create a new local branch at the current commit and switch to it. ' +
      `${hookNote} Fails when the branch already exists.`,
    parameters: branchParameters,
    inputSchema: gitBranchInputSchema,
    approval: {
      operation: 'git.create_branch',
      risk: 'high',
      summarize: async (input, context) => {
        const { git } = await runOptions(context);
        const name = await validateBranchName(git, input.name);
        const status = await readGitStatus(git);
        return {
          summary: `新建并切换到分支：${name}`,
          inputSummary: { name, fromBranch: status.branch, runsHooks: true },
        };
      },
    },
    execute: async (input, context) => {
      const { git } = await runOptions(context);
      const name = await createGitBranch(git, input.name);
      return `已新建并切换到分支 ${name}`;
    },
  };

  const gitSwitchBranch: ToolDefinition<GitSwitchBranchInput, string> = {
    name: 'git_switch_branch',
    description:
      'Switch to an existing local branch. Refused when tracked files have uncommitted changes. ' +
      hookNote,
    parameters: branchParameters,
    inputSchema: gitBranchInputSchema,
    approval: {
      operation: 'git.switch_branch',
      risk: 'high',
      summarize: async (input, context) => {
        const { git } = await runOptions(context);
        const name = await validateBranchName(git, input.name);
        const status = await readGitStatus(git);
        return {
          summary: `切换到分支：${name}`,
          inputSummary: { name, fromBranch: status.branch, runsHooks: true },
        };
      },
    },
    execute: async (input, context) => {
      const { git } = await runOptions(context);
      const name = await switchGitBranch(git, input.name);
      return `已切换到分支 ${name}`;
    },
  };

  return Object.freeze({
    gitStatus: Object.freeze(gitStatus),
    gitDiff: Object.freeze(gitDiff),
    gitLog: Object.freeze(gitLog),
    gitCommit: Object.freeze(gitCommit),
    gitCreateBranch: Object.freeze(gitCreateBranch),
    gitSwitchBranch: Object.freeze(gitSwitchBranch),
  });
}

/** Operations whose Approval is required in `trust` mode as well as `ask`. */
export const gitWriteOperations: readonly string[] = [
  'git.commit',
  'git.create_branch',
  'git.switch_branch',
];
