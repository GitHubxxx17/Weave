import { z } from 'zod';
import type { StudioProject, StudioSession } from './app-types.js';

export const lastSessionStorageKey = 'weave.studio.lastSession.v1';

const lastSessionSchema = z.object({
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
});

export type LastSession = z.infer<typeof lastSessionSchema>;

/** A root Session is one the user created; Agent task child Sessions are not. */
export function isRootSession(session: Pick<StudioSession, 'taskOrigin'>): boolean {
  return session.taskOrigin === undefined;
}

export function readLastSession(
  storage: Pick<Storage, 'getItem'> = localStorage,
): LastSession | null {
  try {
    const raw = storage.getItem(lastSessionStorageKey);
    if (raw === null) return null;
    const parsed = lastSessionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeLastSession(
  value: LastSession,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  try {
    storage.setItem(lastSessionStorageKey, JSON.stringify(value));
  } catch {
    // Remembering the last Session is best effort.
  }
}

/**
 * Picks the Session to open at startup: the remembered one when it still exists and is
 * not archived, otherwise the newest root Session of the first Project. A child task
 * Session is never opened directly; its root Session is opened instead.
 */
export function pickStartupSession(
  projects: readonly StudioProject[],
  remembered: LastSession | null,
): { readonly project: StudioProject; readonly session: StudioSession } | undefined {
  const isOpenable = (session: StudioSession): boolean =>
    session.archivedAt === null && isRootSession(session);

  if (remembered !== null) {
    const project = projects.find((candidate) => candidate.id === remembered.projectId);
    const stored = project?.sessions.find((session) => session.id === remembered.sessionId);
    if (project !== undefined && stored !== undefined) {
      const target =
        stored.taskOrigin === undefined
          ? stored
          : project.sessions.find((session) => session.id === stored.taskOrigin?.rootSessionId);
      if (target !== undefined && isOpenable(target)) return { project, session: target };
    }
  }

  const firstProject = projects[0];
  const firstSession = firstProject?.sessions.find(isOpenable);
  return firstProject === undefined || firstSession === undefined
    ? undefined
    : { project: firstProject, session: firstSession };
}
