import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A second process can create the owner database and start its first transaction between the
 * moment this process sees "no owner database" and the moment it checks the owner's sidecars.
 * The hook below runs exactly then, so the interleaving is the same on every run.
 */
const hooks = vi.hoisted(() => ({ afterMissingOwner: undefined as (() => void) | undefined }));

vi.mock('../src/plugin-store-paths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/plugin-store-paths.js')>();
  return {
    ...actual,
    async readStorePathIdentity(path: string, kind: 'file' | 'directory') {
      const identity = await actual.readStorePathIdentity(path, kind);
      const hook = hooks.afterMissingOwner;
      if (identity === undefined && path.endsWith('ownership.sqlite') && hook !== undefined) {
        hooks.afterMissingOwner = undefined;
        hook();
      }
      return identity;
    },
  };
});

const { acquireManagedStoreLease } = await import('../src/plugin-store-lease.js');
const { validateStorePaths } = await import('../src/plugin-store-paths.js');

const databaseId = '145c7021-9281-4dbb-97d8-d7da00055aa2';
const directories: string[] = [];
const winners: DatabaseSync[] = [];

afterEach(() => {
  hooks.afterMissingOwner = undefined;
  for (const winner of winners.splice(0)) {
    if (winner.isOpen) winner.close();
  }
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'weave-store-race-')));
  directories.push(parent);
  const databaseFile = join(parent, 'authority.sqlite');
  const directory = join(parent, 'store');
  writeFileSync(databaseFile, '');
  mkdirSync(directory);
  return { databaseFile, directory, owner: join(directory, 'ownership.sqlite') };
}

describe('managed store acquisition against a racing first owner', () => {
  it('reports busy, not invalid, when the other contender creates the owner database after the first look', async () => {
    const { databaseFile, directory, owner } = fixture();
    const paths = await validateStorePaths({
      databaseFile,
      directory,
      initialBinding: 'allow-unbound',
    });
    expect(paths.ownerIdentity).toBeUndefined();
    hooks.afterMissingOwner = () => {
      // What the winning contender does: create the file, open it and write inside an
      // exclusive transaction, which leaves a rollback journal beside it.
      const winner = new DatabaseSync(owner);
      winners.push(winner);
      winner.exec('BEGIN EXCLUSIVE');
      winner.exec('CREATE TABLE winner_marker (value INTEGER)');
      if (!existsSync(`${owner}-journal`)) writeFileSync(`${owner}-journal`, '');
    };

    await expect(
      acquireManagedStoreLease({
        paths,
        databaseId,
        existingRegistration: null,
        initialBinding: 'allow-unbound',
      }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/^plugin-store-(busy|recovery-required)$/),
    });
    expect(winners[0]?.isTransaction).toBe(true);
  });

  it('still rejects a journal that has no owner database as invalid', async () => {
    const { databaseFile, directory, owner } = fixture();
    const paths = await validateStorePaths({
      databaseFile,
      directory,
      initialBinding: 'allow-unbound',
    });
    hooks.afterMissingOwner = () => writeFileSync(`${owner}-journal`, '');

    await expect(
      acquireManagedStoreLease({
        paths,
        databaseId,
        existingRegistration: null,
        initialBinding: 'allow-unbound',
      }),
    ).rejects.toMatchObject({ code: 'plugin-store-invalid' });
    expect(existsSync(owner)).toBe(false);
  });
});
