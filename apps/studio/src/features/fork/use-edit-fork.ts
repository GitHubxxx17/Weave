import { useCallback, useRef, useState } from 'react';
import type { SessionDetail } from '../workspace/workspace-types.js';
import { forkErrorMessage, forkSession } from './fork-api.js';
import type { EditForkTarget, ForkDraftImage } from './edit-fork-dialog.js';

export interface UseEditForkOptions {
  /** Called once the new Session exists and its first execution was accepted. */
  readonly onForked: (detail: SessionDetail) => void;
}

/**
 * State of the "edit and fork" dialog. One request id is kept per confirmed
 * edit, so a retry after a lost response reuses the Session it already made;
 * changing the text or images starts a new request.
 */
export function useEditFork({ onForked }: UseEditForkOptions) {
  const [target, setTarget] = useState<EditForkTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ readonly key: string; readonly requestId: string } | null>(null);
  const alive = useRef(0);

  const open = useCallback((next: EditForkTarget) => {
    alive.current += 1;
    attempt.current = null;
    setError(null);
    setBusy(false);
    setTarget(next);
  }, []);
  const close = useCallback(() => {
    alive.current += 1;
    setTarget(null);
    setBusy(false);
    setError(null);
  }, []);
  const submit = useCallback(
    async (text: string, images: readonly ForkDraftImage[]) => {
      if (target === null || busy) return;
      const key = JSON.stringify([target.turnId, text, images]);
      if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
      const ticket = ++alive.current;
      setBusy(true);
      setError(null);
      try {
        const result = await forkSession(target.sessionId, {
          requestId: attempt.current.requestId,
          turnId: target.turnId,
          message: {
            role: 'user',
            content: [
              ...(text === '' ? [] : [{ type: 'text' as const, text }]),
              ...images.map((image) => ({ type: 'image' as const, ...image })),
            ],
          },
        });
        if (ticket !== alive.current) return;
        setTarget(null);
        setBusy(false);
        onForked(result.session);
      } catch (cause) {
        if (ticket !== alive.current) return;
        // A lost response keeps the request id so a retry finds the same Session;
        // a definite refusal does not, since the Server discarded what it made.
        if (!(cause instanceof TypeError)) attempt.current = null;
        setError(forkErrorMessage(cause));
        setBusy(false);
      }
    },
    [target, busy, onForked],
  );
  return { target, busy, error, open, close, submit };
}
