import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  createSqliteUserHookStore,
  maxUserHooks,
  UserHookLimitError,
} from '../src/user-hook-store.js';

async function openStore() {
  const directory = await mkdtemp(join(process.env.KIROCREW_SCRATCH ?? tmpdir(), 'hook-store-'));
  const filename = join(directory, 'weave.sqlite');
  await writeFile(filename, '');
  return { filename, store: createSqliteUserHookStore({ filename }) };
}

const sample = {
  name: '检查',
  event: 'preToolUse' as const,
  matcher: 'git_*',
  command: 'echo hi',
};

describe('user Hook store', () => {
  it('creates, lists in creation order, updates in place and removes', async () => {
    const { store } = await openStore();
    const first = store.create(sample);
    const second = store.create({ ...sample, name: '第二个', event: 'stop', matcher: undefined });
    expect(first).toMatchObject({ timeoutSeconds: 10, onError: 'allow', enabled: true });
    expect(store.list().map((hook) => hook.name)).toEqual(['检查', '第二个']);
    expect(store.get(second.id)).toEqual(second);

    const updated = store.update(first.id, {
      ...sample,
      name: '改名',
      timeoutSeconds: 30,
      onError: 'block',
      enabled: false,
    });
    expect(updated).toMatchObject({
      id: first.id,
      name: '改名',
      timeoutSeconds: 30,
      enabled: false,
    });
    expect(store.list()[0]).toEqual(updated);
    expect(store.update('missing', sample)).toBeUndefined();

    expect(store.remove(first.id)).toBe(true);
    expect(store.remove(first.id)).toBe(false);
    expect(store.list().map((hook) => hook.id)).toEqual([second.id]);
  });

  it('rejects invalid input and ignores rows that no longer fit the schema', async () => {
    const { store, filename } = await openStore();
    expect(() => store.create({ ...sample, timeoutSeconds: 99 })).toThrow();
    expect(() => store.create({ ...sample, event: 'nope' as never })).toThrow();
    const valid = store.create(sample);
    const database = new DatabaseSync(filename);
    database
      .prepare(
        `INSERT INTO user_hooks (id, position, name, event, matcher, command, timeout_seconds, on_error, enabled, updated_at)
         VALUES ('bad', 99, 'x', 'bogus', NULL, 'true', 10, 'allow', 1, '')`,
      )
      .run();
    database.close();
    expect(store.list().map((hook) => hook.id)).toEqual([valid.id]);
  });

  it('refuses more than the maximum number of Hooks', async () => {
    const { store } = await openStore();
    for (let index = 0; index < maxUserHooks; index += 1) store.create(sample);
    expect(() => store.create(sample)).toThrow(UserHookLimitError);
  });

  it('keeps Hooks across store instances', async () => {
    const { store, filename } = await openStore();
    const created = store.create(sample);
    expect(createSqliteUserHookStore({ filename }).get(created.id)).toEqual(created);
  });
});
