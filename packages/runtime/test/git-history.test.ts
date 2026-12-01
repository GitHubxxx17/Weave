import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GitOperationError,
  readGitCommitFileContents,
  readGitCommitFiles,
  readGitCommitPage,
  readGitCommits,
  type GitRunOptions,
} from '../src/index.js';
import { parseGitCommitFiles, parseGitCommits } from '../src/git-history.js';

const scratchRoot = process.env.KIROCREW_SCRATCH ?? tmpdir();
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface Repo {
  readonly root: string;
  readonly options: GitRunOptions;
  git(...args: string[]): string;
}

async function createRepo(): Promise<Repo> {
  const base = await mkdtemp(join(scratchRoot, 'weave-git-history-'));
  temporaryDirectories.push(base);
  const home = join(base, 'home');
  const root = join(base, 'repo');
  await mkdir(home);
  await mkdir(root);
  await writeFile(
    join(home, '.gitconfig'),
    '[user]\n\tname = Tester\n\temail = tester@example.com\n[init]\n\tdefaultBranch = main\n',
  );
  const environment = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', env: environment });
  git('init', '-q');
  return {
    root,
    options: { cwd: root, environment: () => environment },
    git,
  };
}

async function commitFile(repo: Repo, name: string, content: string, message: string) {
  await writeFile(join(repo.root, name), content);
  repo.git('add', '.');
  repo.git('commit', '-q', '-m', message);
  return repo.git('rev-parse', 'HEAD').trim();
}

describe('readGitCommits', { timeout: 30_000 }, () => {
  it('returns an empty list for a repository without commits', async () => {
    const repo = await createRepo();
    expect(await readGitCommits(repo.options)).toEqual([]);
  });

  it('pages newest first and reports refs', async () => {
    const repo = await createRepo();
    const first = await commitFile(repo, 'a.txt', '1\n', 'first');
    for (let n = 2; n <= 5; n += 1) await commitFile(repo, 'a.txt', `${n}\n`, `commit ${n}`);
    repo.git('tag', 'v1', first);
    repo.git('update-ref', 'refs/remotes/origin/main', first);

    const page = await readGitCommits(repo.options, { limit: 2 });
    expect(page.map((commit) => commit.subject)).toEqual(['commit 5', 'commit 4']);
    expect(page[0]?.refs).toEqual([
      { name: 'HEAD', kind: 'head' },
      { name: 'main', kind: 'branch' },
    ]);
    expect(page[0]).toMatchObject({
      authorName: 'Tester',
      authorEmail: 'tester@example.com',
    });
    expect(page[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(page[0]?.sha.startsWith(page[0]?.shortSha ?? 'x')).toBe(true);
    expect(Number.isNaN(Date.parse(page[0]?.authoredAt ?? ''))).toBe(false);

    const rest = await readGitCommits(repo.options, { limit: 10, skip: 2 });
    expect(rest.map((commit) => commit.subject)).toEqual(['commit 3', 'commit 2', 'first']);
    expect(rest[2]?.refs).toEqual(
      expect.arrayContaining([
        { name: 'origin/main', kind: 'remote' },
        { name: 'v1', kind: 'tag' },
      ]),
    );
    expect(rest[2]?.refs).toHaveLength(2);
  });

  it('keeps special characters and multi-line messages intact', async () => {
    const repo = await createRepo();
    await commitFile(
      repo,
      'a.txt',
      '1\n',
      'title "quoted" | , 中文 ✓ %H\n\nbody line\nsecond line',
    );
    await commitFile(repo, 'a.txt', '2\n', 'after');
    const commits = await readGitCommits(repo.options);
    expect(commits.map((commit) => commit.subject)).toEqual([
      'after',
      'title "quoted" | , 中文 ✓ %H',
    ]);
  });

  it('reports whether another page exists', async () => {
    const repo = await createRepo();
    for (let n = 1; n <= 3; n += 1) await commitFile(repo, 'a.txt', `${n}\n`, `c${n}`);
    const first = await readGitCommitPage(repo.options, { limit: 2 });
    expect(first.commits.map((commit) => commit.subject)).toEqual(['c3', 'c2']);
    expect(first.hasMore).toBe(true);
    const last = await readGitCommitPage(repo.options, { limit: 2, skip: 2 });
    expect(last.commits.map((commit) => commit.subject)).toEqual(['c1']);
    expect(last.hasMore).toBe(false);
    expect((await readGitCommitPage(repo.options, { limit: 3 })).hasMore).toBe(false);
  });

  it('rejects an out-of-range limit or skip', async () => {
    const repo = await createRepo();
    await commitFile(repo, 'a.txt', '1\n', 'first');
    await expect(readGitCommits(repo.options, { limit: 0 })).rejects.toMatchObject({
      code: 'git-invalid-argument',
    });
    await expect(readGitCommits(repo.options, { limit: 201 })).rejects.toMatchObject({
      code: 'git-invalid-argument',
    });
    await expect(readGitCommits(repo.options, { skip: -1 })).rejects.toMatchObject({
      code: 'git-invalid-argument',
    });
  });

  it('rejects a folder that is not a repository', async () => {
    const base = await mkdtemp(join(scratchRoot, 'weave-git-history-plain-'));
    temporaryDirectories.push(base);
    await expect(
      readGitCommits({
        cwd: base,
        environment: () => ({ PATH: process.env.PATH ?? '', GIT_CEILING_DIRECTORIES: base }),
      }),
    ).rejects.toBeInstanceOf(GitOperationError);
  });

  it('parses records whose subject contains the field separator and drops a cut record', () => {
    const record = (subject: string): string =>
      ['a'.repeat(40), 'aaaaaaa', subject, 'N', 'e@x', '2026-01-01T00:00:00+08:00', ''].join(
        '\x1f',
      ) + '\x1e';
    const output = `${record('one\x1ftwo')}\n${record('cut')}${'b'.repeat(10)}`;
    expect(parseGitCommits(output, true).map((commit) => commit.subject)).toEqual(['one\x1ftwo']);
  });
});

describe('readGitCommitFiles', { timeout: 30_000 }, () => {
  it('lists the first commit against the empty tree', async () => {
    const repo = await createRepo();
    const sha = await commitFile(repo, 'a.txt', '1\n', 'first');
    expect(await readGitCommitFiles(repo.options, sha)).toEqual({
      files: [{ status: 'A', path: 'a.txt' }],
      truncated: false,
    });
  });

  it('reports modified, deleted and renamed files', async () => {
    const repo = await createRepo();
    await writeFile(join(repo.root, 'keep.txt'), 'keep\n');
    await writeFile(join(repo.root, 'gone.txt'), 'gone\n');
    await writeFile(join(repo.root, 'old-name.txt'), 'same content for rename detection\nline 2\n');
    repo.git('add', '.');
    repo.git('commit', '-q', '-m', 'base');
    await writeFile(join(repo.root, 'keep.txt'), 'changed\n');
    repo.git('rm', '-q', 'gone.txt');
    repo.git('mv', 'old-name.txt', 'new-name.txt');
    repo.git('add', '.');
    repo.git('commit', '-q', '-m', 'edit');
    const sha = repo.git('rev-parse', 'HEAD').trim();
    const { files } = await readGitCommitFiles(repo.options, sha.slice(0, 8));
    expect(files).toEqual(
      expect.arrayContaining([
        { status: 'M', path: 'keep.txt' },
        { status: 'D', path: 'gone.txt' },
        { status: 'R', path: 'new-name.txt', originalPath: 'old-name.txt' },
      ]),
    );
    expect(files).toHaveLength(3);
  });

  it('compares a merge commit with its first parent', async () => {
    const repo = await createRepo();
    await commitFile(repo, 'a.txt', '1\n', 'base');
    repo.git('checkout', '-q', '-b', 'side');
    await commitFile(repo, 'side.txt', 'side\n', 'side work');
    repo.git('checkout', '-q', 'main');
    await commitFile(repo, 'main.txt', 'main\n', 'main work');
    repo.git('merge', '-q', '--no-ff', 'side', '-m', 'merge side');
    const sha = repo.git('rev-parse', 'HEAD').trim();
    expect((await readGitCommitFiles(repo.options, sha)).files).toEqual([
      { status: 'A', path: 'side.txt' },
    ]);
  });

  it('rejects malformed and unknown commit ids', async () => {
    const repo = await createRepo();
    await commitFile(repo, 'a.txt', '1\n', 'first');
    for (const bad of ['', 'HEAD', '--output=x', 'zzzzzzz', 'abc', 'a'.repeat(41)]) {
      await expect(readGitCommitFiles(repo.options, bad)).rejects.toMatchObject({
        code: 'git-invalid-argument',
      });
    }
    await expect(readGitCommitFiles(repo.options, 'deadbeef')).rejects.toMatchObject({
      code: 'git-commit-not-found',
    });
  });

  it('parses name-status output', () => {
    expect(parseGitCommitFiles('M\0a\0R100\0old\0new\0D\0gone\0')).toEqual({
      files: [
        { status: 'M', path: 'a' },
        { status: 'R', path: 'new', originalPath: 'old' },
        { status: 'D', path: 'gone' },
      ],
      truncated: false,
    });
  });
});

describe('readGitCommitFileContents', { timeout: 30_000 }, () => {
  it('returns both sides, and null for a side without the file', async () => {
    const repo = await createRepo();
    const first = await commitFile(repo, 'a.txt', 'one\n', 'first');
    const second = await commitFile(repo, 'a.txt', 'two\n', 'second');
    const third = await commitFile(repo, 'b.txt', 'bee\n', 'add b');
    expect(await readGitCommitFileContents(repo.options, first, 'a.txt')).toEqual({
      oldContent: null,
      newContent: 'one\n',
      truncated: false,
    });
    expect(await readGitCommitFileContents(repo.options, second, 'a.txt')).toEqual({
      oldContent: 'one\n',
      newContent: 'two\n',
      truncated: false,
    });
    expect(await readGitCommitFileContents(repo.options, third, 'a.txt')).toMatchObject({
      oldContent: 'two\n',
      newContent: 'two\n',
    });
    repo.git('rm', '-q', 'b.txt');
    repo.git('commit', '-q', '-m', 'remove b');
    const removed = repo.git('rev-parse', 'HEAD').trim();
    expect(await readGitCommitFileContents(repo.options, removed, 'b.txt')).toEqual({
      oldContent: 'bee\n',
      newContent: null,
      truncated: false,
    });
  });

  it('reads the parent side of a rename from the original path', async () => {
    const repo = await createRepo();
    await commitFile(repo, 'old.txt', 'line one\nline two\nline three\n', 'base');
    repo.git('mv', 'old.txt', 'new.txt');
    repo.git('commit', '-q', '-m', 'rename');
    const sha = repo.git('rev-parse', 'HEAD').trim();
    expect(await readGitCommitFileContents(repo.options, sha, 'new.txt', 'old.txt')).toEqual({
      oldContent: 'line one\nline two\nline three\n',
      newContent: 'line one\nline two\nline three\n',
      truncated: false,
    });
    expect((await readGitCommitFileContents(repo.options, sha, 'new.txt')).oldContent).toBeNull();
    await expect(
      readGitCommitFileContents(repo.options, sha, 'new.txt', '../x'),
    ).rejects.toMatchObject({ code: 'git-invalid-argument' });
  });

  it('rejects paths outside the folder and malformed commit ids', async () => {
    const repo = await createRepo();
    const sha = await commitFile(repo, 'a.txt', 'one\n', 'first');
    for (const bad of ['../x', '/etc/passwd', '-p', '', '.']) {
      await expect(readGitCommitFileContents(repo.options, sha, bad)).rejects.toMatchObject({
        code: 'git-invalid-argument',
      });
    }
    await expect(readGitCommitFileContents(repo.options, 'nope', 'a.txt')).rejects.toMatchObject({
      code: 'git-invalid-argument',
    });
  });
});
