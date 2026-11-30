import {
  executionContextKey,
  executionContextsSchema,
  maxMcpResourcesPerMessage,
  type ExecutionContext,
  type ExecutionContextKind,
} from '../file-context/execution-context-types.js';
import {
  fileReferenceSchema,
  fileReferencesSchema,
  type FileReference,
} from '../file-context/file-context-types.js';
import { useCallback, useRef, useState, type RefObject, type SetStateAction } from 'react';
export interface ComposerOwner {
  readonly sessionId: string;
  readonly projectId: string;
  readonly rootKey: string;
  readonly epoch: number;
}
export interface PreparedInsertion {
  readonly owner: ComposerOwner;
  readonly panelRef: string;
  readonly serverEpoch: string;
  readonly generation: number;
  readonly authorityEpoch: number;
  readonly formId: string;
  readonly requestEpoch: number;
  readonly text: string;
}
export type InsertPreparedResult = 'inserted' | 'stale';
export interface PanelInsertionContext {
  readonly owner: ComposerOwner;
  readonly panelRef: string;
  readonly serverEpoch: string;
  readonly generation: number;
  readonly authorityEpoch: number;
  readonly visible: boolean;
  readonly lifetime: string;
}
interface Draft {
  readonly text: string;
  readonly images: readonly unknown[];
  readonly files: readonly FileReference[];
  readonly contexts: readonly ExecutionContext[];
  readonly literalSend: boolean;
  readonly revision: number;
  readonly owner?: ComposerOwner;
  readonly sampling?: DraftSamplingSettings | undefined;
}
export interface DraftSamplingSettings {
  readonly provider: string;
  readonly model: string;
  readonly useProviderDefaults?: boolean | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
}
export interface DraftCapture {
  readonly owner: ComposerOwner;
  readonly revision: number;
}
export interface DraftMigrationTicket {
  readonly source: DraftCapture;
  readonly destination: ComposerOwner;
  readonly revision: number;
}
export function sameComposerOwner(a: ComposerOwner, b: ComposerOwner): boolean {
  return (
    a.epoch === b.epoch &&
    a.sessionId === b.sessionId &&
    a.projectId === b.projectId &&
    a.rootKey === b.rootKey
  );
}
function ownerKey(sessionId: string, projectId: string, rootKey: string): string {
  return JSON.stringify([projectId, rootKey, sessionId || null]);
}
function draftKey(owner: ComposerOwner): string {
  return owner.sessionId !== ''
    ? JSON.stringify(['session', owner.sessionId])
    : JSON.stringify(['provisional', owner.projectId, owner.rootKey]);
}
function contextKey(c: PanelInsertionContext | null): string {
  return c === null
    ? ''
    : JSON.stringify([
        c.owner,
        c.panelRef,
        c.serverEpoch,
        c.generation,
        c.authorityEpoch,
        c.visible,
        c.lifetime,
      ]);
}
const emptyDraft = (): Draft => ({
  text: '',
  images: [],
  files: [],
  contexts: [],
  literalSend: false,
  revision: 0,
});
/** App-owned draft and interaction authority. Owner epochs deliberately survive Session ABA. */
export function useComposerDraft(options: {
  sessionId: string;
  projectId: string;
  rootKey: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const [, render] = useState(0);
  const state = useRef<{
    owner: ComposerOwner;
    key: string;
    buckets: Map<string, Draft>;
    sequence: number;
    panel: PanelInsertionContext | null;
    token: number;
    formId: string;
    consumed: boolean;
    ticket: DraftMigrationTicket | null;
    migrationPending: boolean;
  }>({
    owner: {
      sessionId: options.sessionId,
      projectId: options.projectId,
      rootKey: options.rootKey,
      epoch: 1,
    },
    key: ownerKey(options.sessionId, options.projectId, options.rootKey),
    buckets: new Map(),
    sequence: 0,
    panel: null,
    token: 0,
    formId: '',
    consumed: true,
    ticket: null,
    migrationPending: false,
  });
  const requested = ownerKey(options.sessionId, options.projectId, options.rootKey);
  const current = state.current;
  if (current.migrationPending && current.key === requested) current.migrationPending = false;
  if (
    current.key !== requested &&
    !(
      current.migrationPending &&
      current.ticket !== null &&
      requested ===
        ownerKey(
          current.ticket.source.owner.sessionId,
          current.ticket.source.owner.projectId,
          current.ticket.source.owner.rootKey,
        )
    )
  ) {
    current.migrationPending = false;
    current.owner = {
      sessionId: options.sessionId,
      projectId: options.projectId,
      rootKey: options.rootKey,
      epoch: current.owner.epoch + 1,
    };
    current.key = requested;
    current.panel = null;
    current.token += 1;
    current.consumed = true;
  }
  if (!current.buckets.has(draftKey(current.owner)))
    current.buckets.set(draftKey(current.owner), emptyDraft());
  const stored = current.buckets.get(draftKey(current.owner))!;
  const rootChanged =
    stored.owner !== undefined &&
    (stored.owner.rootKey !== current.owner.rootKey ||
      stored.owner.projectId !== current.owner.projectId);
  if (rootChanged) current.sequence += 1;
  const active = {
    ...stored,
    ...(rootChanged ? { files: [], contexts: [], revision: current.sequence } : {}),
    owner: current.owner,
  };
  current.buckets.delete(draftKey(current.owner));
  current.buckets.set(draftKey(current.owner), active);
  while (current.buckets.size > 129) {
    const oldest = current.buckets.keys().next().value;
    if (oldest === undefined) break;
    current.buckets.delete(oldest);
  }
  const update = useCallback((fn: (d: Draft) => Omit<Draft, 'revision'>) => {
    const s = state.current;
    const draft = s.buckets.get(draftKey(s.owner)) ?? emptyDraft();
    s.sequence += 1;
    s.buckets.set(draftKey(s.owner), { ...fn(draft), revision: s.sequence });
    render((n) => n + 1);
  }, []);
  const setText = useCallback(
    (value: SetStateAction<string>) =>
      update((d) => ({ ...d, text: typeof value === 'function' ? value(d.text) : value })),
    [update],
  );
  const setImages = useCallback(
    <T>(value: SetStateAction<readonly T[]>) =>
      update((d) => ({
        ...d,
        images: typeof value === 'function' ? value(d.images as readonly T[]) : value,
      })),
    [update],
  );
  const addFile = useCallback(
    (owner: ComposerOwner, path: string): 'added' | 'duplicate' | 'full' | 'stale' => {
      const s = state.current;
      if (!sameComposerOwner(s.owner, owner)) return 'stale';
      const file = fileReferenceSchema.parse({ path });
      const draft = s.buckets.get(draftKey(s.owner)) ?? emptyDraft();
      if (draft.files.some((entry) => entry.path === path)) return 'duplicate';
      if (draft.files.length >= 8) return 'full';
      update((d) => ({ ...d, files: [...d.files, file] }));
      return 'added';
    },
    [update],
  );
  const removeFile = useCallback(
    (path: string): void => {
      const s = state.current;
      if (!s.buckets.get(draftKey(s.owner))?.files.some((file) => file.path === path)) return;
      update((d) => ({ ...d, files: d.files.filter((file) => file.path !== path) }));
    },
    [update],
  );
  const setFiles = useCallback(
    (files: readonly FileReference[]): void => {
      const validated = files.length === 0 ? [] : fileReferencesSchema.parse(files);
      update((d) => ({ ...d, files: validated }));
    },
    [update],
  );
  const addContext = useCallback(
    (
      owner: ComposerOwner,
      context: ExecutionContext | ExecutionContextKind,
    ): 'added' | 'duplicate' | 'full' | 'stale' => {
      const s = state.current;
      if (!sameComposerOwner(s.owner, owner)) return 'stale';
      const next: ExecutionContext =
        typeof context === 'string' ? ({ kind: context } as ExecutionContext) : context;
      const draft = s.buckets.get(draftKey(s.owner)) ?? emptyDraft();
      if (draft.contexts.some((entry) => executionContextKey(entry) === executionContextKey(next)))
        return 'duplicate';
      if (
        next.kind === 'mcp-resource' &&
        draft.contexts.filter((entry) => entry.kind === 'mcp-resource').length >=
          maxMcpResourcesPerMessage
      )
        return 'full';
      update((d) => ({ ...d, contexts: [...d.contexts, next] }));
      return 'added';
    },
    [update],
  );
  const removeContext = useCallback(
    (key: string): void => {
      const s = state.current;
      if (
        !s.buckets
          .get(draftKey(s.owner))
          ?.contexts.some((entry) => executionContextKey(entry) === key)
      )
        return;
      update((d) => ({
        ...d,
        contexts: d.contexts.filter((entry) => executionContextKey(entry) !== key),
      }));
    },
    [update],
  );
  const setContexts = useCallback(
    (contexts: readonly ExecutionContext[]): void => {
      const validated = contexts.length === 0 ? [] : executionContextsSchema.parse(contexts);
      update((d) => ({ ...d, contexts: validated }));
    },
    [update],
  );
  const resetLiteral = useCallback(() => update((d) => ({ ...d, literalSend: false })), [update]);
  const markLiteral = useCallback(() => update((d) => ({ ...d, literalSend: true })), [update]);
  const setSampling = useCallback(
    (sampling: DraftSamplingSettings | undefined) => update((d) => ({ ...d, sampling })),
    [update],
  );
  const read = useCallback((): Draft => {
    const s = state.current;
    return s.buckets.get(draftKey(s.owner)) ?? emptyDraft();
  }, []);
  const isOwnerCurrent = useCallback(
    (owner: ComposerOwner) => sameComposerOwner(state.current.owner, owner),
    [],
  );
  const setPanelContext = useCallback((panel: PanelInsertionContext) => {
    const s = state.current;
    if (contextKey(s.panel) !== contextKey(panel)) {
      s.token += 1;
      s.consumed = true;
      s.panel = panel;
    }
  }, []);
  const invalidatePanel = useCallback((lifetime?: string) => {
    const s = state.current;
    if (lifetime === undefined || s.panel?.lifetime === lifetime) {
      s.token += 1;
      s.panel = null;
      s.consumed = true;
    }
  }, []);
  const beginPrepare = useCallback((formId: string): number => {
    const s = state.current;
    s.token += 1;
    s.formId = formId;
    s.consumed = false;
    render((n) => n + 1);
    return s.token;
  }, []);
  const isRequestCurrent = useCallback((value: PreparedInsertion): boolean => {
    const s = state.current;
    const p = s.panel;
    return (
      p !== null &&
      p.visible &&
      s.token === value.requestEpoch &&
      s.formId === value.formId &&
      sameComposerOwner(value.owner, s.owner) &&
      sameComposerOwner(p.owner, s.owner) &&
      p.panelRef === value.panelRef &&
      p.serverEpoch === value.serverEpoch &&
      p.generation === value.generation &&
      p.authorityEpoch === value.authorityEpoch
    );
  }, []);
  const isPreparedCurrent = useCallback(
    (value: PreparedInsertion) => !state.current.consumed && isRequestCurrent(value),
    [isRequestCurrent],
  );
  const insertPrepared = useCallback(
    (value: PreparedInsertion): InsertPreparedResult => {
      if (!isPreparedCurrent(value)) return 'stale';
      state.current.consumed = true;
      update((d) => ({
        ...d,
        text: d.text && value.text ? `${d.text}\n\n${value.text}` : d.text + value.text,
        literalSend: true,
      }));
      const input = options.inputRef?.current;
      input?.focus();
      if (input !== undefined && input !== null) {
        const length = state.current.buckets.get(draftKey(state.current.owner))!.text.length;
        requestAnimationFrame(() => {
          if (isOwnerCurrent(value.owner)) {
            input.focus();
            input.setSelectionRange(length, length);
          }
        });
      }
      return 'inserted';
    },
    [isPreparedCurrent, isOwnerCurrent, options.inputRef, update],
  );
  const capture = useCallback((): DraftCapture => {
    const s = state.current;
    return { owner: s.owner, revision: s.buckets.get(draftKey(s.owner))!.revision };
  }, []);
  const migrateProvisional = useCallback(
    (
      source: DraftCapture,
      sessionId: string,
      projectId: string,
      rootKey: string,
    ): DraftMigrationTicket | null => {
      const s = state.current;
      const draft = s.buckets.get(draftKey(s.owner));
      if (
        source.owner.sessionId !== '' ||
        !sameComposerOwner(source.owner, s.owner) ||
        draft?.revision !== source.revision
      )
        return null;
      const destination = { sessionId, projectId, rootKey, epoch: s.owner.epoch + 1 };
      const ticket = { source, destination, revision: source.revision };
      s.buckets.delete(draftKey(s.owner));
      s.key = ownerKey(sessionId, projectId, rootKey);
      s.owner = destination;
      s.buckets.set(draftKey(s.owner), { ...draft, owner: destination });
      s.panel = null;
      s.token += 1;
      s.consumed = true;
      s.ticket = ticket;
      s.migrationPending = true;
      render((n) => n + 1);
      return ticket;
    },
    [],
  );
  const clearSubmittedDraftIfCurrent = useCallback(
    (source: DraftCapture, ticket: DraftMigrationTicket | null = null): boolean => {
      const s = state.current;
      const owner =
        ticket !== null && s.ticket === ticket && ticket.source === source
          ? ticket.destination
          : source.owner;
      const draft = s.buckets.get(draftKey(owner));
      if (
        draft?.owner === undefined ||
        !sameComposerOwner(owner, draft.owner) ||
        draft.revision !== source.revision
      )
        return false;
      s.sequence += 1;
      s.buckets.set(draftKey(owner), { ...emptyDraft(), revision: s.sequence, owner });
      s.ticket = null;
      render((n) => n + 1);
      return true;
    },
    [],
  );
  return {
    owner: current.owner,
    draft: active,
    setText,
    setImages,
    addFile,
    removeFile,
    setFiles,
    addContext,
    removeContext,
    setContexts,
    rootChanged,
    resetLiteral,
    markLiteral,
    setSampling,
    read,
    isOwnerCurrent,
    setPanelContext,
    invalidatePanel,
    beginPrepare,
    isPreparedCurrent,
    isRequestCurrent,
    insertPrepared,
    capture,
    migrateProvisional,
    clearSubmittedDraftIfCurrent,
  };
}
export type ComposerDraftController = ReturnType<typeof useComposerDraft>;
