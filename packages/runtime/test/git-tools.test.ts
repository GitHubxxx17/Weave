import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildGitEnvironment,
  createApprovalBroker,
  createGitTools,
  createToolPipeline,
  createToolRegistry,
  createWorkspacePolicy,
  type ApprovalRequest,
  type ToolPermissionMode,
} from '../src/index.js';
import { approvalRequiredForMode } from '../src/approval-risk.js';

const scratchRoot = process.env.KIROCREW_SCRATCH ?? tmpdir();
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface Fixture {
  readonly root: string;
  readonly home: string;
}

function git(root: string, home: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

/** Creates a Git repository with one commit in a scratch directory. */
async function createRepository(): Promise<Fixture> {
  const base = await mkdtemp(join(scratchRoot, 'weave-git-tools-'));
  temporaryDirectories.push(base);
  const home = join(base, 'home');
  const root = join(base, 'repo');
  await mkdir(home);
  await mkdir(root);
  await writeFile(
    join(home, '.gitconfig'),
    '[user]\n\tname = Tester\n\temail = tester@example.com\n[init]\n\tdefaultBranch = main\n',
  );
  git(root, home, 'init', '-q');
  await writeFile(join(root, 'a.txt'), 'one\n');
  await writeFile(join(root, 'b.txt'), 'two\n');
  git(root, home, 'add', '.');
  git(root, home, 'commit', '-q', '-m', 'first commit');
  return { root, home };
}

function createHarness(
  fixture: Fixture,
  options: {
    readonly baseEnvironment?: NodeJS.ProcessEnv;
    readonly hookTimeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly root?: string;
  } = {},
) {
  const approvalBroker = createApprovalBroker();
  const registry = createToolRegistry();
  const tools = createGitTools({
    workspace: createWorkspacePolicy({ root: options.root ?? fixture.root }),
    environment: () => ({
      PATH: process.env.PATH ?? '',
      HOME: fixture.home,
      ...options.baseEnvironment,
    }),
    ...(options.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: options.hookTimeoutMs }),
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
  });
  for (const tool of Object.values(tools)) {
    registry.register(tool as never);
  }
  const pipeline = createToolPipeline({ registry, approvalBroker });
  return { approvalBroker, pipeline, tools };
}

async function waitForPending(
  approvalBroker: ReturnType<typeof createApprovalBroker>,
  execution: Promise<unknown>,
): Promise<ApprovalRequest | undefined> {
  let settled = false;
  execution.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const pending = approvalBroker.list().find((request) => request.status === 'pending');
    if (pending !== undefined) {
      return pending;
    }
    if (settled) {
      return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('No pending approval');
}

async function run(
  harness: ReturnType<typeof createHarness>,
  name: string,
  args: Record<string, unknown>,
  permissionMode: ToolPermissionMode = 'yolo',
): Promise<string> {
  const result = await harness.pipeline.execute({
    toolCallId: `call-${name}`,
    name,
    arguments: JSON.stringify(args),
    permissionMode,
  });
  return result.content;
}

/** Runs a call and returns the error it fails with, including its cause code. */
async function runFailure(
  harness: ReturnType<typeof createHarness>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ code: string; causeCode: string | undefined; message: string }> {
  try {
    await run(harness, name, args);
  } catch (error: unknown) {
    const failure = error as { code: string; cause?: { code?: string; message?: string } };
    return {
      code: failure.code,
      causeCode: failure.cause?.code,
      message: failure.cause?.message ?? '',
    };
  }
  throw new Error('Expected the call to fail');
}

// Each test builds a real repository (init, add, commit) and then runs Git through the tools:
// about 1.5 s when idle, over the default 5 s on loaded CI runners.
describe.skipIf(process.platform === 'win32')('git read-only tools', { timeout: 30_000 }, () => {
  it('git_status reports branch, upstream and changed files', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    await writeFile(join(fixture.root, 'new file.txt'), 'x\n');
    git(fixture.root, fixture.home, 'rm', '-q', 'b.txt');
    const harness = createHarness(fixture);

    const output = await run(harness, 'git_status', {});

    expect(output).toContain('分支：main');
    expect(output).toContain('上游：无');
    expect(output).toContain(' M a.txt');
    expect(output).toContain('D  b.txt');
    expect(output).toContain('?? new file.txt');
  });

  it('git_status reports a clean tree and ahead/behind counts', async () => {
    const fixture = await createRepository();
    const remote = join(fixture.root, '..', 'remote.git');
    git(fixture.root, fixture.home, 'init', '-q', '--bare', remote);
    git(fixture.root, fixture.home, 'remote', 'add', 'origin', remote);
    git(fixture.root, fixture.home, 'push', '-q', '-u', 'origin', 'main');
    await writeFile(join(fixture.root, 'a.txt'), 'two\n');
    git(fixture.root, fixture.home, 'commit', '-q', '-am', 'second');
    const harness = createHarness(fixture);

    const output = await run(harness, 'git_status', {});

    expect(output).toContain('上游：origin/main（领先 1，落后 0）');
    expect(output).toContain('工作区干净');
  });

  it('git_diff shows working-tree and staged changes and supports stat and paths', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    await writeFile(join(fixture.root, 'b.txt'), 'staged\n');
    git(fixture.root, fixture.home, 'add', 'b.txt');
    const harness = createHarness(fixture);

    const working = await run(harness, 'git_diff', {});
    expect(working).toContain('+changed');
    expect(working).not.toContain('+staged');

    const staged = await run(harness, 'git_diff', { staged: true });
    expect(staged).toContain('+staged');

    const stat = await run(harness, 'git_diff', { stat: true });
    expect(stat).toContain('a.txt');
    expect(stat).not.toContain('+changed');

    const onePath = await run(harness, 'git_diff', { paths: ['b.txt'], staged: true });
    expect(onePath).toContain('b.txt');
    expect(await run(harness, 'git_diff', { paths: ['b.txt'] })).toContain('没有差异');
  });

  it('git_diff does not run external diff programs from the repository config', async () => {
    const fixture = await createRepository();
    const marker = join(fixture.root, '..', 'ext-ran');
    git(fixture.root, fixture.home, 'config', 'diff.external', `touch ${marker}`);
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    const harness = createHarness(fixture);

    expect(await run(harness, 'git_diff', {})).toContain('+changed');
    await expect(readFile(marker)).rejects.toThrow();
  });

  it('git_log lists recent commits, optionally for one path', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'two\n');
    git(fixture.root, fixture.home, 'commit', '-q', '-am', 'touch a');
    const harness = createHarness(fixture);

    const all = await run(harness, 'git_log', {});
    expect(all).toContain('touch a');
    expect(all).toContain('first commit');
    expect(all).toContain('Tester');

    const limited = await run(harness, 'git_log', { limit: 1 });
    expect(limited).toContain('touch a');
    expect(limited).not.toContain('first commit');

    const forB = await run(harness, 'git_log', { paths: ['b.txt'] });
    expect(forB).toContain('first commit');
    expect(forB).not.toContain('touch a');
  });

  it('read-only tools need no Approval in any mode', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture);
    for (const mode of ['ask', 'trust', 'yolo'] as const) {
      for (const name of ['git_status', 'git_diff', 'git_log']) {
        await expect(run(harness, name, {}, mode)).resolves.toEqual(expect.any(String));
      }
    }
    expect(harness.approvalBroker.list()).toHaveLength(0);
    expect(harness.tools.gitStatus.readOnly).toBe(true);
    expect(harness.tools.gitCommit.readOnly).not.toBe(true);
  });

  it('fails with git-not-repository outside a Git repository', async () => {
    const fixture = await createRepository();
    const plain = await mkdtemp(join(scratchRoot, 'weave-git-plain-'));
    temporaryDirectories.push(plain);
    const harness = createHarness(fixture, { root: plain });

    for (const name of ['git_status', 'git_diff', 'git_log']) {
      expect(await runFailure(harness, name, {})).toMatchObject({
        code: 'tool-execution-failed',
        causeCode: 'git-not-repository',
      });
    }
  });

  it('rejects paths that start with "-", leave the workspace, or are absolute elsewhere', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture);

    for (const bad of ['--output=/tmp/x', '-p', '../outside.txt', '/etc/passwd']) {
      expect(await runFailure(harness, 'git_diff', { paths: [bad] })).toMatchObject({
        causeCode: 'git-invalid-argument',
      });
    }
    expect(await runFailure(harness, 'git_log', { paths: ['-n1'] })).toMatchObject({
      causeCode: 'git-invalid-argument',
    });
  });

  it('truncates long output and says so', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'line\n'.repeat(5000));
    const harness = createHarness(fixture, { maxOutputBytes: 2000 });

    const output = await run(harness, 'git_diff', {});

    expect(Buffer.byteLength(output)).toBeLessThan(2500);
    expect(output).toContain('已截断');
  });

  it('does not honour GIT_DIR from the base environment or pass secrets on', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture, {
      baseEnvironment: { GIT_DIR: join(fixture.root, '..', 'nowhere'), GIT_WORK_TREE: '/' },
    });
    expect(await run(harness, 'git_status', {})).toContain('分支：main');

    const environment = buildGitEnvironment({
      PATH: '/bin',
      HOME: '/home/u',
      GIT_DIR: '/x',
      GIT_SSH_COMMAND: 'evil',
      OPENAI_API_KEY: 'k',
      MY_TOKEN: 't',
      WEAVE_SECRET: 's',
      DB_PASSWORD: 'p',
    });
    expect(environment).toMatchObject({
      PATH: '/bin',
      HOME: '/home/u',
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
    });
    expect(Object.keys(environment)).not.toEqual(
      expect.arrayContaining(['GIT_DIR', 'GIT_SSH_COMMAND', 'OPENAI_API_KEY', 'MY_TOKEN']),
    );
    expect(environment.WEAVE_SECRET).toBeUndefined();
    expect(environment.DB_PASSWORD).toBeUndefined();
  });
});

// Same cost as the read-only tools, plus commits and repository hooks.
describe.skipIf(process.platform === 'win32')('git write tools', { timeout: 30_000 }, () => {
  it('require Approval in ask and trust modes but not in yolo', () => {
    for (const operation of ['git.commit', 'git.create_branch', 'git.switch_branch']) {
      expect(approvalRequiredForMode('ask', operation, {})).toBe(true);
      expect(approvalRequiredForMode('trust', operation, {})).toBe(true);
      expect(approvalRequiredForMode('yolo', operation, {})).toBe(false);
    }
  });

  it('git_commit asks in trust mode with the files and message, then commits only the given paths', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    await writeFile(join(fixture.root, 'b.txt'), 'changed too\n');
    const harness = createHarness(fixture);

    const execution = harness.pipeline.execute({
      toolCallId: 'commit-1',
      name: 'git_commit',
      arguments: JSON.stringify({ message: 'update a', paths: ['a.txt'] }),
      permissionMode: 'trust',
    });
    const pending = (await waitForPending(harness.approvalBroker, execution))!;

    expect(pending).toMatchObject({
      toolName: 'git_commit',
      operation: 'git.commit',
      inputSummary: {
        message: 'update a',
        branch: 'main',
        allChanges: false,
        fileCount: 1,
        runsHooks: true,
        files: [{ path: 'a.txt', status: '.M' }],
      },
    });
    harness.approvalBroker.approve(pending.approvalId);
    const result = await execution;

    expect(result.content).toContain('已提交');
    expect(git(fixture.root, fixture.home, 'log', '-1', '--format=%s')).toBe('update a\n');
    expect(git(fixture.root, fixture.home, 'show', '--name-only', '--format=', 'HEAD')).toBe(
      'a.txt\n',
    );
    expect(git(fixture.root, fixture.home, 'status', '--porcelain')).toBe(' M b.txt\n');
  });

  it('git_commit with paths handles a staged deletion, a staged rename and an untracked file', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'c.txt'), 'three\n');
    git(fixture.root, fixture.home, 'add', 'c.txt');
    git(fixture.root, fixture.home, 'commit', '-q', '-m', 'add c');
    git(fixture.root, fixture.home, 'rm', '-q', 'a.txt');
    git(fixture.root, fixture.home, 'mv', 'c.txt', 'd.txt');
    await writeFile(join(fixture.root, 'b.txt'), 'changed\n');
    await writeFile(join(fixture.root, 'e.txt'), 'new\n');
    await writeFile(join(fixture.root, 'left.txt'), 'untouched\n');
    const harness = createHarness(fixture);

    await run(harness, 'git_commit', {
      message: 'mixed',
      paths: ['a.txt', 'c.txt', 'd.txt', 'b.txt', 'e.txt'],
    });

    expect(git(fixture.root, fixture.home, 'status', '--porcelain')).toBe('?? left.txt\n');
    expect(
      git(fixture.root, fixture.home, 'show', '--name-status', '--format=', 'HEAD')
        .trim()
        .split('\n')
        .sort(),
    ).toEqual(['D\ta.txt', 'M\tb.txt', 'A\te.txt', 'R100\tc.txt\td.txt'].sort());
  });

  it('git_commit without paths stages and commits every change, including new files', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    await writeFile(join(fixture.root, 'fresh.txt'), 'new\n');
    const harness = createHarness(fixture);

    await run(harness, 'git_commit', { message: 'everything' });

    expect(git(fixture.root, fixture.home, 'status', '--porcelain')).toBe('');
    expect(
      git(fixture.root, fixture.home, 'show', '--name-only', '--format=', 'HEAD').split('\n'),
    ).toEqual(expect.arrayContaining(['a.txt', 'fresh.txt']));
  });

  it('git_commit rejects nothing-to-commit, empty messages and bad paths', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture);

    expect(await runFailure(harness, 'git_commit', { message: 'x' })).toMatchObject({
      causeCode: 'git-nothing-to-commit',
    });
    expect(await runFailure(harness, 'git_commit', { message: '   ' })).toMatchObject({
      causeCode: 'git-invalid-argument',
    });
    expect(
      await runFailure(harness, 'git_commit', { message: 'x', paths: ['--amend'] }),
    ).toMatchObject({ causeCode: 'git-invalid-argument' });
    expect(
      await runFailure(harness, 'git_commit', { message: 'x', paths: ['../elsewhere'] }),
    ).toMatchObject({ causeCode: 'git-invalid-argument' });
    expect(git(fixture.root, fixture.home, 'rev-list', '--count', 'HEAD')).toBe('1\n');
  });

  it('git_commit does not accept amend, no-verify or other unknown parameters', async () => {
    const fixture = await createRepository();
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    const harness = createHarness(fixture);

    for (const extra of [{ amend: true }, { noVerify: true }, { args: ['--amend'] }]) {
      expect(await runFailure(harness, 'git_commit', { message: 'x', ...extra })).toMatchObject({
        code: 'tool-invalid-arguments',
      });
    }
  });

  it('git_commit runs repository hooks with a filtered environment', async () => {
    const fixture = await createRepository();
    const envDump = join(fixture.root, '..', 'hook-env.txt');
    const hook = join(fixture.root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, `#!/bin/sh\nenv > '${envDump}'\nexit 0\n`);
    await chmod(hook, 0o755);
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    const harness = createHarness(fixture, {
      baseEnvironment: {
        OPENAI_API_KEY: 'sk-test',
        WEAVE_DATA: 'secret',
        GIT_SSH_COMMAND: 'evil',
      },
    });

    await run(harness, 'git_commit', { message: 'with hook' });

    const dump = await readFile(envDump, 'utf8');
    expect(dump).toContain('GIT_TERMINAL_PROMPT=0');
    expect(dump).not.toContain('sk-test');
    expect(dump).not.toContain('WEAVE_DATA');
    expect(dump).not.toContain('GIT_SSH_COMMAND');
  });

  it('git_commit stops when a hook rejects the commit', async () => {
    const fixture = await createRepository();
    const hook = join(fixture.root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\necho lint failed >&2\nexit 1\n');
    await chmod(hook, 0o755);
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    const harness = createHarness(fixture);

    const failure = await runFailure(harness, 'git_commit', { message: 'blocked' });

    expect(failure.causeCode).toBe('git-command-failed');
    expect(failure.message).toContain('lint failed');
    expect(git(fixture.root, fixture.home, 'rev-list', '--count', 'HEAD')).toBe('1\n');
  });

  it('stops a hook that runs past the timeout, including its child processes', async () => {
    const fixture = await createRepository();
    const hook = join(fixture.root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nsleep 30\n');
    await chmod(hook, 0o755);
    await writeFile(join(fixture.root, 'a.txt'), 'changed\n');
    const harness = createHarness(fixture, { hookTimeoutMs: 400 });

    const startedAt = Date.now();
    const failure = await runFailure(harness, 'git_commit', { message: 'slow' });

    expect(failure.causeCode).toBe('git-timeout');
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  });

  it('git_create_branch asks with the branch name, then creates and switches', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture);

    const execution = harness.pipeline.execute({
      toolCallId: 'branch-1',
      name: 'git_create_branch',
      arguments: JSON.stringify({ name: 'feat/login' }),
      permissionMode: 'ask',
    });
    const pending = (await waitForPending(harness.approvalBroker, execution))!;
    expect(pending).toMatchObject({
      operation: 'git.create_branch',
      summary: '新建并切换到分支：feat/login',
      inputSummary: { name: 'feat/login', fromBranch: 'main' },
    });
    harness.approvalBroker.approve(pending.approvalId);
    await execution;

    expect(git(fixture.root, fixture.home, 'branch', '--show-current')).toBe('feat/login\n');
    expect(await runFailure(harness, 'git_create_branch', { name: 'feat/login' })).toMatchObject({
      causeCode: 'git-branch-exists',
    });
  });

  it('rejects unsafe branch names', async () => {
    const fixture = await createRepository();
    const harness = createHarness(fixture);

    for (const name of ['-x', '--orphan', 'a..b', 'a b', 'x.lock', 'HEAD', 'a~1', 'a:b', '/a']) {
      expect(await runFailure(harness, 'git_create_branch', { name })).toMatchObject({
        causeCode: 'git-invalid-argument',
      });
      expect(await runFailure(harness, 'git_switch_branch', { name })).toMatchObject({
        causeCode: 'git-invalid-argument',
      });
    }
  });

  it('git_switch_branch switches, refuses unknown branches and refuses with uncommitted changes', async () => {
    const fixture = await createRepository();
    git(fixture.root, fixture.home, 'branch', 'other');
    const harness = createHarness(fixture);

    expect(await runFailure(harness, 'git_switch_branch', { name: 'missing' })).toMatchObject({
      causeCode: 'git-branch-not-found',
    });

    await writeFile(join(fixture.root, 'a.txt'), 'dirty\n');
    expect(await runFailure(harness, 'git_switch_branch', { name: 'other' })).toMatchObject({
      causeCode: 'git-dirty-worktree',
    });
    expect(git(fixture.root, fixture.home, 'branch', '--show-current')).toBe('main\n');

    git(fixture.root, fixture.home, 'checkout', '-q', '--', 'a.txt');
    await writeFile(join(fixture.root, 'untracked.txt'), 'x\n');
    expect(await run(harness, 'git_switch_branch', { name: 'other' })).toContain('other');
    expect(git(fixture.root, fixture.home, 'branch', '--show-current')).toBe('other\n');
  });

  it('write tools fail with git-not-repository outside a repository', async () => {
    const fixture = await createRepository();
    const plain = await mkdtemp(join(scratchRoot, 'weave-git-plain-'));
    temporaryDirectories.push(plain);
    const harness = createHarness(fixture, { root: plain });

    expect(await runFailure(harness, 'git_commit', { message: 'x' })).toMatchObject({
      causeCode: 'git-not-repository',
    });
    expect(await runFailure(harness, 'git_create_branch', { name: 'x' })).toMatchObject({
      causeCode: 'git-not-repository',
    });
  });
});
