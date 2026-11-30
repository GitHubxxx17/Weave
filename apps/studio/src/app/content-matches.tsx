import { Archive } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import type { ContentSearchState } from '../features/search/use-content-search.js';
import type { SearchHit, SearchResult, SearchSnippet } from '../features/search/search-types.js';
import './content-matches.css';

export type ContentMatchesProps = {
  readonly state: ContentSearchState;
  readonly onOpen: (result: SearchResult, hit: SearchHit) => void;
};

const kindLabels: Record<SearchHit['kind'], string> = {
  title: '标题',
  user: '你',
  assistant: 'Agent',
};

/**
 * Renders a snippet as plain text nodes: ranges slice the string, so user
 * content can never become markup.
 */
export function SnippetText({ snippet }: { readonly snippet: SearchSnippet }): ReactElement {
  const parts: ReactNode[] = [];
  let cursor = 0;
  const ranges = [...snippet.ranges].sort((a, b) => a.start - b.start);
  for (const range of ranges) {
    if (range.start < cursor) continue;
    if (range.start > cursor) parts.push(snippet.text.slice(cursor, range.start));
    parts.push(
      <mark className="content-match-mark" key={range.start}>
        {snippet.text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  }
  if (cursor < snippet.text.length) parts.push(snippet.text.slice(cursor));
  return (
    <>
      {snippet.leadingEllipsis ? '…' : null}
      {parts}
      {snippet.trailingEllipsis ? '…' : null}
    </>
  );
}

/** The “内容匹配” group shown under the session list while a content search is active. */
export function ContentMatches({ state, onOpen }: ContentMatchesProps): ReactElement | null {
  if (state.status === 'idle') return null;
  return (
    <section className="content-matches" aria-label="内容匹配">
      <p className="section-label">内容匹配</p>
      {state.status === 'loading' ? (
        <p className="session-empty" role="status">
          正在搜索会话内容…
        </p>
      ) : state.status === 'error' ? (
        <p className="session-empty" role="alert">
          {state.message}
        </p>
      ) : state.results.length === 0 ? (
        <p className="session-empty">没有内容匹配的会话</p>
      ) : (
        <ul className="content-match-list">
          {state.results.map((result) => (
            <li className="content-match-session" key={result.sessionId}>
              <p className="content-match-heading">
                <strong>{result.sessionTitle}</strong>
                <small>{result.projectName}</small>
                {result.archived ? (
                  <span className="content-match-archived">
                    <Archive aria-hidden="true" />
                    已归档
                  </span>
                ) : null}
              </p>
              {result.hits.map((hit) => (
                <button
                  className="content-match-hit"
                  type="button"
                  key={`${hit.kind}:${hit.messageId ?? 'title'}`}
                  aria-label={`打开会话 ${result.sessionTitle} 的${kindLabels[hit.kind]}匹配`}
                  onClick={() => onOpen(result, hit)}
                >
                  <small>{kindLabels[hit.kind]}</small>
                  <span>
                    <SnippetText snippet={hit.snippet} />
                  </span>
                </button>
              ))}
            </li>
          ))}
        </ul>
      )}
      {state.status === 'ready' && state.truncated ? (
        <p className="session-empty">结果过多，仅显示部分，请输入更多文字缩小范围。</p>
      ) : null}
    </section>
  );
}
