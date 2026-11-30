import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createInMemorySessionEventStore,
  createSessionProjectionCache,
  type NewSessionEvent,
  type SessionEventStore,
} from '@weave/session';
import { createInMemoryProjectStore, type ProjectStore } from '@weave/workspace';
import { createApp } from '../src/app.js';
import {
  buildSnippet,
  createSessionSearchService,
  type SessionSearchResponse,
} from '../src/session-search.js';

const resources: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

const text = (messageId: string, role: 'user' | 'assistant', value: string, turnId?: string) =>
  ({
    type: 'message.created',
    payload: {
      messageId,
      message: { role, content: [{ type: 'text', text: value }] },
      ...(turnId === undefined ? {} : { turnId }),
    },
  }) as NewSessionEvent;

async function session(
  store: SessionEventStore,
  projects: ProjectStore,
  projectId: string,
  title: string,
  events: readonly NewSessionEvent[] = [],
): Promise<string> {
  const id = randomUUID();
  await store.append(id, [{ type: 'session.created', payload: { title } }, ...events]);
  await projects.attachSession(projectId, id);
  return id;
}

async function setup(now?: () => number) {
  const projects = createInMemoryProjectStore();
  const store = createInMemorySessionEventStore();
  resources.push(projects, store);
  const service = createSessionSearchService({
    projectStore: projects,
    sessionStore: store,
    projectionCache: createSessionProjectionCache(store),
    ...(now === undefined ? {} : { now }),
  });
  const app = createApp({ status: 'running' } as never, { sessionSearchService: service });
  const alpha = await projects.createProject({ name: 'Alpha', folderName: 'alpha' });
  const beta = await projects.createProject({ name: 'Beta', folderName: 'beta' });
  return { projects, store, service, app, alpha, beta };
}

async function get(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  const response = await app.request(path, init);
  return {
    status: response.status,
    body: (await response.json()) as SessionSearchResponse & { error: { code: string } },
  };
}

describe('buildSnippet', () => {
  const filler = '前文'.repeat(60);
  it('keeps about 40 characters on each side and reports structured ranges', () => {
    const value = `${filler}缓存${filler}`;
    const snippet = buildSnippet(value, '缓存')!;
    expect(snippet.text).toHaveLength(40 + 2 + 40);
    expect(snippet.leadingEllipsis).toBe(true);
    expect(snippet.trailingEllipsis).toBe(true);
    expect(snippet.ranges).toEqual([{ start: 40, end: 42 }]);
    expect(snippet.text.slice(40, 42)).toBe('缓存');
  });

  it('marks every match inside the window and matches case-insensitively', () => {
    const snippet = buildSnippet('Cache then cache then CACHE', 'cache')!;
    expect(snippet.ranges).toEqual([
      { start: 0, end: 5 },
      { start: 11, end: 16 },
      { start: 22, end: 27 },
    ]);
    expect(snippet.leadingEllipsis).toBe(false);
    expect(snippet.trailingEllipsis).toBe(false);
  });

  it('returns user content as plain text without markup', () => {
    const snippet = buildSnippet('<img src=x onerror=alert(1)> <b>hit</b> & "quote"', 'hit')!;
    expect(snippet.text).toBe('<img src=x onerror=alert(1)> <b>hit</b> & "quote"');
    expect(JSON.stringify(snippet)).not.toContain('<mark>');
    expect(snippet.text.slice(snippet.ranges[0]!.start, snippet.ranges[0]!.end)).toBe('hit');
  });

  it('does not cut an emoji in half and escapes regular expression characters', () => {
    const value = `${'😀'.repeat(30)}a.b${'😀'.repeat(30)}`;
    const snippet = buildSnippet(value, 'a.b')!;
    expect(snippet.text).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(snippet.text).not.toMatch(/^[\uDC00-\uDFFF]/);
    expect(buildSnippet('axb', 'a.b')).toBeUndefined();
  });
});

describe('GET /search/sessions', () => {
  it('returns sessions with hits, message ids, turn ids and project names', async () => {
    const { projects, store, app, alpha } = await setup();
    const id = await session(store, projects, alpha.id, '修复会话投影缓存', [
      text('u1', 'user', '请检查投影缓存为什么变慢'),
      {
        type: 'turn.started',
        payload: { turnId: 'turn-1', userMessageId: 'u1' },
      } as NewSessionEvent,
      text('a1', 'assistant', '投影缓存在重启后需要重建', 'turn-1'),
      {
        type: 'turn.completed',
        payload: { turnId: 'turn-1', status: 'completed' },
      } as NewSessionEvent,
    ]);
    const { status, body } = await get(app, `/search/sessions?q=${encodeURIComponent('投影缓存')}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ query: '投影缓存', mode: 'scan', truncated: false });
    expect(body.results).toHaveLength(1);
    const [result] = body.results;
    expect(result).toMatchObject({
      sessionId: id,
      projectId: alpha.id,
      projectName: 'Alpha',
      sessionTitle: '修复会话投影缓存',
      archived: false,
    });
    const byKind = Object.fromEntries(result!.hits.map((hit) => [hit.kind, hit]));
    expect(byKind.user).toMatchObject({ messageId: 'u1', turnId: 'turn-1' });
    expect(byKind.assistant).toMatchObject({ messageId: 'a1', turnId: 'turn-1' });
    expect(byKind.title).toBeDefined();
    expect(byKind.title!.messageId).toBeUndefined();
    const range = byKind.user!.snippet.ranges[0]!;
    expect(byKind.user!.snippet.text.slice(range.start, range.end)).toBe('投影缓存');
  });

  async function forked(
    context: Awaited<ReturnType<typeof setup>>,
    source: string,
    events: readonly NewSessionEvent[],
  ): Promise<string> {
    const id = randomUUID();
    await context.store.append(id, [
      {
        type: 'session.created',
        payload: { title: '分叉', forkedFrom: { sessionId: source, turnId: 'turn-2' } },
      },
      ...events,
    ]);
    await context.projects.attachSession(context.alpha.id, id);
    return id;
  }

  it('returns a message copied into a fork only for the source Session', async () => {
    const context = await setup();
    const source = await session(context.store, context.projects, context.alpha.id, '原会话', [
      text('u1', 'user', 'unique-copied-phrase 的第一问'),
      text('u2', 'user', 'only-in-source 第二问'),
    ]);
    const fork = await forked(context, source, [
      text('u1', 'user', 'unique-copied-phrase 的第一问'),
      text('u9', 'user', 'only-in-fork 改写后的问题'),
    ]);

    const copied = await get(context.app, '/search/sessions?q=unique-copied-phrase');
    const own = await get(context.app, '/search/sessions?q=only-in-fork');

    expect(copied.body.results.map((entry) => entry.sessionId)).toEqual([source]);
    expect(own.body.results.map((entry) => entry.sessionId)).toEqual([fork]);
  });

  it('keeps a fork hit when the source Session is deleted', async () => {
    const context = await setup();
    const source = await session(context.store, context.projects, context.alpha.id, '原会话', [
      text('u1', 'user', 'unique-copied-phrase 的第一问'),
    ]);
    const fork = await forked(context, source, [
      text('u1', 'user', 'unique-copied-phrase 的第一问'),
    ]);
    await context.store.append(source, [{ type: 'session.deleted', payload: {} }]);

    const result = await get(context.app, '/search/sessions?q=unique-copied-phrase');

    expect(result.body.results.map((entry) => entry.sessionId)).toEqual([fork]);
  });

  it('still returns the title of a fork whose messages are all copies', async () => {
    const context = await setup();
    const source = await session(context.store, context.projects, context.alpha.id, '原会话', [
      text('u1', 'user', 'copied-text'),
    ]);
    const fork = await forked(context, source, [text('u1', 'user', 'copied-text')]);

    const result = await get(context.app, `/search/sessions?q=${encodeURIComponent('分叉')}`);

    expect(result.body.results.map((entry) => entry.sessionId)).toEqual([fork]);
  });

  it('filters by project and answers 404 for an unknown project', async () => {
    const { projects, store, app, alpha, beta } = await setup();
    await session(store, projects, alpha.id, 'A', [text('u1', 'user', 'shared keyword here')]);
    await session(store, projects, beta.id, 'B', [text('u2', 'user', 'shared keyword there')]);
    const all = await get(app, '/search/sessions?q=keyword');
    expect(all.body.results.map((entry) => entry.projectName).sort()).toEqual(['Alpha', 'Beta']);
    const onlyBeta = await get(app, `/search/sessions?q=keyword&projectId=${beta.id}`);
    expect(onlyBeta.body.results.map((entry) => entry.projectName)).toEqual(['Beta']);
    const missing = await get(app, '/search/sessions?q=keyword&projectId=nope');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('workspace-project-not-found');
  });

  it('marks archived sessions, hides deleted ones and ignores unattached sessions', async () => {
    const { projects, store, app, alpha } = await setup();
    const archived = await session(store, projects, alpha.id, '归档的', [
      text('u1', 'user', 'findme alpha'),
    ]);
    const deleted = await session(store, projects, alpha.id, '删除的', [
      text('u2', 'user', 'findme beta'),
    ]);
    await session(store, projects, alpha.id, '正常的', [text('u3', 'user', 'findme gamma')]);
    await store.append(randomUUID(), [
      { type: 'session.created', payload: { title: 'unattached' } },
      text('u4', 'user', 'findme delta'),
    ]);
    await store.append(archived, [{ type: 'session.archived', payload: {} }]);
    await store.append(deleted, [{ type: 'session.deleted', payload: {} }]);
    const { body } = await get(app, '/search/sessions?q=findme');
    expect(body.results.map((entry) => [entry.sessionTitle, entry.archived]).sort()).toEqual([
      ['归档的', true],
      ['正常的', false],
    ]);
  });

  it('caps hits per session and the number of sessions', async () => {
    const { projects, store, app, alpha } = await setup();
    await session(
      store,
      projects,
      alpha.id,
      '多命中',
      Array.from({ length: 8 }, (_, index) => text(`m${index}`, 'user', `重复内容 ${index}`)),
    );
    for (let index = 0; index < 4; index++) {
      await session(store, projects, alpha.id, `s${index}`, [
        text(`x${index}`, 'user', '重复内容'),
      ]);
    }
    const all = await get(app, '/search/sessions?q=重复内容');
    expect(all.body.results).toHaveLength(5);
    expect(Math.max(...all.body.results.map((entry) => entry.hits.length))).toBe(3);
    const limited = await get(app, '/search/sessions?q=重复内容&limit=2');
    expect(limited.body.results).toHaveLength(2);
  });

  it('stops at the deadline and reports truncation', async () => {
    let clock = 0;
    const { projects, store, app, alpha } = await setup(() => (clock += 1500));
    for (let index = 0; index < 4; index++) {
      await session(store, projects, alpha.id, `s${index}`, [
        text(`x${index}`, 'user', '超时测试内容'),
      ]);
    }
    const { body } = await get(app, '/search/sessions?q=超时测试');
    expect(body.truncated).toBe(true);
    expect(body.results.length).toBeLessThan(4);
  });

  it.each([
    ['', 'empty'],
    ['a', 'one character'],
    ['%20%20a%20%20', 'one character after trimming'],
    ['x'.repeat(101), 'over 100 characters'],
  ])('rejects query %s (%s)', async (q) => {
    const { app } = await setup();
    const { status, body } = await get(app, `/search/sessions?q=${q}`);
    expect(status).toBe(400);
    expect(body.error.code).toBe('session-search-invalid-query');
  });

  it.each([
    '/search/sessions?q=ab&limit=0',
    '/search/sessions?q=ab&limit=51',
    '/search/sessions?q=ab&limit=x',
    '/search/sessions?q=ab&extra=1',
    '/search/sessions?q=ab&q=cd',
    '/search/sessions',
  ])('rejects %s', async (path) => {
    const { app } = await setup();
    expect((await get(app, path)).status).toBe(400);
  });

  it('accepts exactly 2 and exactly 100 characters', async () => {
    const { app } = await setup();
    expect((await get(app, '/search/sessions?q=ab')).status).toBe(200);
    expect((await get(app, `/search/sessions?q=${'x'.repeat(100)}`)).status).toBe(200);
  });

  it('answers 503 without a service or a Store search index', async () => {
    expect(
      (await get(createApp({ status: 'running' } as never, {}), '/search/sessions?q=ab')).status,
    ).toBe(503);
    const projects = createInMemoryProjectStore();
    const store = createInMemorySessionEventStore();
    resources.push(projects, store);
    const { searchIndex: _unused, ...bare } = store;
    void _unused;
    const service = createSessionSearchService({
      projectStore: projects,
      sessionStore: bare as SessionEventStore,
      projectionCache: createSessionProjectionCache(store),
    });
    const app = createApp({ status: 'running' } as never, { sessionSearchService: service });
    const { status, body } = await get(app, '/search/sessions?q=ab');
    expect(status).toBe(503);
    expect(body.error.code).toBe('session-search-unavailable');
  });

  it('is covered by the local request guard', async () => {
    const { app } = await setup();
    for (const headers of [
      { Host: 'evil.example:4317' },
      { Host: '127.0.0.1:4317', Origin: 'http://evil.example' },
      { Host: '127.0.0.1:4317', 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      const { status, body } = await get(app, '/search/sessions?q=ab', { headers });
      expect(status).toBe(403);
      expect(body.error.code).toBe('local-request-forbidden');
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request('/search/sessions', {
        method,
        headers: { 'Content-Type': 'text/plain' },
        body: '{}',
      });
      expect(response.status).toBe(415);
    }
    const forged = await app.request('/search/sessions', {
      method: 'POST',
      headers: { Host: 'evil.example:4317', 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(forged.status).toBe(403);
  });
});
