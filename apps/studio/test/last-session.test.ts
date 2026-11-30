import { describe, expect, it } from 'vitest';
import type { StudioProject, StudioSession } from '../src/app/app-types.js';
import {
  lastSessionStorageKey,
  pickStartupSession,
  readLastSession,
  writeLastSession,
} from '../src/app/last-session.js';

function session(id: string, extra: Partial<StudioSession> = {}): StudioSession {
  return {
    id,
    title: id,
    lastUsedLabel: '',
    archivedAt: null,
    messages: [],
    turns: [],
    detailKnown: false,
    ...extra,
  };
}

const origin = { taskId: 't', rootSessionId: 'root', parentSessionId: 'root' };
const project = (sessions: StudioSession[], id = 'p1'): StudioProject =>
  ({ id, name: id, folderName: id, folderPath: '/x', sessions }) as StudioProject;

describe('last session memory', () => {
  const projects = [
    project([session('child', { taskOrigin: origin }), session('newer'), session('root')]),
  ];

  it('falls back to the newest root session, skipping task and archived sessions', () => {
    const list = [
      project([
        session('child', { taskOrigin: origin }),
        session('old', { archivedAt: '2026-01-01T00:00:00.000Z' }),
        session('root'),
      ]),
    ];
    expect(pickStartupSession(list, null)?.session.id).toBe('root');
  });

  it('restores a remembered session', () => {
    expect(pickStartupSession(projects, { projectId: 'p1', sessionId: 'root' })?.session.id).toBe(
      'root',
    );
  });

  it('opens the root of a remembered task session', () => {
    expect(pickStartupSession(projects, { projectId: 'p1', sessionId: 'child' })?.session.id).toBe(
      'root',
    );
  });

  it('ignores missing or archived remembered sessions', () => {
    const list = [project([session('a'), session('b', { archivedAt: 'x' })])];
    expect(pickStartupSession(list, { projectId: 'p1', sessionId: 'b' })?.session.id).toBe('a');
    expect(pickStartupSession(list, { projectId: 'p1', sessionId: 'zz' })?.session.id).toBe('a');
    expect(pickStartupSession(list, { projectId: 'gone', sessionId: 'b' })?.session.id).toBe('a');
  });

  it('returns nothing when there is no root session', () => {
    expect(
      pickStartupSession([project([session('child', { taskOrigin: origin })])], null),
    ).toBeUndefined();
  });

  it('validates stored data', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(readLastSession(storage)).toBeNull();
    writeLastSession({ projectId: 'p', sessionId: 's' }, storage);
    expect(readLastSession(storage)).toEqual({ projectId: 'p', sessionId: 's' });
    store.set(lastSessionStorageKey, '{"projectId":""}');
    expect(readLastSession(storage)).toBeNull();
    store.set(lastSessionStorageKey, 'not json');
    expect(readLastSession(storage)).toBeNull();
  });
});
