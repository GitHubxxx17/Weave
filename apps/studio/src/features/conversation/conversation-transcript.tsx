import { Fragment, useMemo, useState, type ReactElement } from 'react';
import {
  defaultTranscriptOptions,
  transcriptMarkdown,
  transcriptMessages,
  type TranscriptOptions,
} from './conversation-transcript-model.js';
import type { ConversationSnapshot } from './conversation-types.js';

export { conversationTranscript } from './conversation-transcript-model.js';

const storageKey = 'weave.studio.transcript.v1';

function loadOptions(): TranscriptOptions {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(storageKey) ?? '{}',
    ) as Partial<TranscriptOptions>;
    return {
      reasoning: parsed.reasoning === true,
      tools: parsed.tools === true,
    };
  } catch {
    return defaultTranscriptOptions;
  }
}

function saveOptions(options: TranscriptOptions): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(options));
  } catch {
    // Preference only; a full or blocked storage must not break the view.
  }
}

/** Plain text with fenced code blocks shown in a monospace block. */
function Body({ text }: { readonly text: string }): ReactElement {
  const parts = text.split(/```[^\n]*\n([\s\S]*?)(?:```|$)/);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <pre key={index} className="transcript-code">
            <code>{part.replace(/\n$/, '')}</code>
          </pre>
        ) : part.trim() === '' ? (
          <Fragment key={index} />
        ) : (
          <p key={index} className="transcript-text">
            {part.replace(/^\n+|\n+$/g, '')}
          </p>
        ),
      )}
    </>
  );
}

export function ConversationTranscript({
  snapshot,
  onClose,
}: {
  readonly snapshot: ConversationSnapshot;
  readonly onClose: () => void;
}): ReactElement {
  const [options, setOptions] = useState(loadOptions);
  const [copied, setCopied] = useState(false);
  const messages = useMemo(() => transcriptMessages(snapshot, options), [snapshot, options]);
  const markdown = useMemo(() => transcriptMarkdown(messages), [messages]);
  const change = (next: TranscriptOptions): void => {
    setOptions(next);
    saveOptions(next);
  };
  return (
    <section className="conversation-transcript" aria-label="完整会话文本">
      <header>
        <h3>完整文本</h3>
        <div className="conversation-transcript-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              void navigator.clipboard?.writeText(markdown);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? '已复制' : '复制'}
          </button>
          <button type="button" className="secondary-button" onClick={onClose}>
            关闭
          </button>
        </div>
      </header>
      <div className="conversation-transcript-options">
        <label>
          <input
            type="checkbox"
            checked={options.reasoning}
            onChange={(event) => change({ ...options, reasoning: event.currentTarget.checked })}
          />
          包含思考过程
        </label>
        <label>
          <input
            type="checkbox"
            checked={options.tools}
            onChange={(event) => change({ ...options, tools: event.currentTarget.checked })}
          />
          包含工具调用
        </label>
      </div>
      <div className="conversation-transcript-body" tabIndex={0} aria-label="完整会话文本内容">
        {messages.map((message) => (
          <article key={message.id} className="transcript-message">
            <h4>
              {message.speaker}
              {message.time === '' ? null : <time>{message.time}</time>}
            </h4>
            {message.reasoning.length > 0 ? (
              <blockquote className="transcript-reasoning">
                <strong>思考</strong>
                {message.reasoning.map((part, index) => (
                  <p key={index}>{part}</p>
                ))}
              </blockquote>
            ) : null}
            <Body text={message.text} />
            {message.tools.length > 0 ? (
              <ul className="transcript-tools">
                {message.tools.map((tool, index) => (
                  <li key={index}>
                    {tool.summary}
                    {tool.failed ? <span className="transcript-tool-failed">失败</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
