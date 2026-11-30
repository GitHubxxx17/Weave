/** Longest text kept per indexed message or title, in UTF-16 code units. */
export const maxIndexedTextLength = 20_000;
/** Upper bound for the documents one search call returns. */
export const maxSearchDocuments = 500;
/** Newest indexed documents a 1–2 character `LIKE` search looks at. */
export const shortQueryWindow = 20_000;
/** Newest message events the scan fallback examines. */
export const scanMessageWindow = 5000;
/** Newest title events the scan fallback examines. */
export const scanTitleWindow = 2000;

export type SearchDocumentKind = 'title' | 'user' | 'assistant';

/** One searchable piece of text with its location. */
export interface SearchDocument {
  readonly sessionId: string;
  readonly kind: SearchDocumentKind;
  /** Absent for titles. */
  readonly messageId?: string;
  readonly text: string;
}

export interface SessionSearchQuery {
  /** Plain text; matched as a case-insensitive substring. */
  readonly text: string;
  /** Sessions the search may return; everything else is ignored. */
  readonly sessionIds: readonly string[];
  readonly limit: number;
}

/**
 * Derived, rebuildable full-text index over Session events. It never holds
 * facts that are not in the event log.
 */
export interface SessionSearchIndex {
  /** `fts5` uses an FTS5 trigram table; `scan` reads a bounded window of events. */
  readonly mode: 'fts5' | 'scan';
  /** Newest matching documents first. */
  search(query: SessionSearchQuery): Promise<readonly SearchDocument[]>;
  /** Indexes events written while the index was missing or behind. */
  catchUp(): Promise<{ readonly sessions: number; readonly documents: number }>;
}

/** What one event does to the index. */
export type SearchOperation =
  | { readonly op: 'title'; readonly text: string }
  | {
      readonly op: 'message';
      readonly role: 'user' | 'assistant';
      readonly messageId: string;
      readonly text: string;
    }
  | { readonly op: 'delete' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Joins the plain text parts of a message; reasoning, images and tools are not text parts. */
export function messageText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('\n').slice(0, maxIndexedTextLength);
}

/** Maps one persisted event to its index operation, or `undefined` when it is not searchable. */
export function searchOperationFor(event: {
  readonly type: string;
  readonly payload: unknown;
}): SearchOperation | undefined {
  const { payload } = event;
  if (!isRecord(payload)) return undefined;
  if (event.type === 'session.created' || event.type === 'session.renamed') {
    return typeof payload.title === 'string' && payload.title.trim() !== ''
      ? { op: 'title', text: payload.title.slice(0, maxIndexedTextLength) }
      : undefined;
  }
  if (event.type === 'session.deleted') return { op: 'delete' };
  if (event.type === 'message.created') {
    const { message } = payload;
    if (
      typeof payload.messageId !== 'string' ||
      !isRecord(message) ||
      (message.role !== 'user' && message.role !== 'assistant')
    ) {
      return undefined;
    }
    const text = messageText(message.content);
    return text === ''
      ? undefined
      : { op: 'message', role: message.role, messageId: payload.messageId, text };
  }
  return undefined;
}

/** Number of Unicode code points, the unit FTS5 `trigram` counts in. */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** Case-insensitive substring test used to confirm every candidate document. */
export function containsText(haystack: string, needle: string): boolean {
  return haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
}

/** Escapes `%`, `_` and `\` for a `LIKE ... ESCAPE '\'` pattern. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** FTS5 phrase for a plain substring: the text in double quotes, quotes doubled. */
export function ftsPhrase(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
