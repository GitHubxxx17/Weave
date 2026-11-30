import { useEffect, useRef, useState, type ReactElement } from 'react';
import { GitFork, X } from 'lucide-react';

export interface ForkDraftImage {
  readonly mediaType: string;
  readonly data: string;
}

export interface EditForkTarget {
  readonly sessionId: string;
  readonly turnId: string;
  readonly text: string;
  readonly images: readonly ForkDraftImage[];
}

export interface EditForkDialogProps {
  readonly target: EditForkTarget;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmit: (text: string, images: readonly ForkDraftImage[]) => void;
}

/** Edits a finished user message; confirming continues from it in a new Session. */
export function EditForkDialog({
  target,
  busy,
  error,
  onCancel,
  onSubmit,
}: EditForkDialogProps): ReactElement {
  const [text, setText] = useState(target.text);
  const [images, setImages] = useState(target.images);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const empty = text.trim() === '' && images.length === 0;
  return (
    <div className="dialog-backdrop">
      <section
        className="edit-fork-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-fork-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) onCancel();
        }}
      >
        <h2 id="edit-fork-title">
          <GitFork aria-hidden="true" />
          编辑并分叉
        </h2>
        <p className="edit-fork-hint">
          将在同一项目中新建会话，复制这条消息之前的对话，并用修改后的内容重新开始。原会话保持不变。
        </p>
        <textarea
          ref={field}
          className="edit-fork-input"
          aria-label="修改消息"
          value={text}
          disabled={busy}
          rows={6}
          onChange={(event) => setText(event.target.value)}
        />
        {images.length > 0 ? (
          <ul className="edit-fork-images" aria-label="消息图片">
            {images.map((image, index) => (
              <li key={index}>
                <img
                  src={`data:${image.mediaType};base64,${image.data}`}
                  alt={`图片 ${index + 1}`}
                />
                <button
                  type="button"
                  aria-label={`移除图片 ${index + 1}`}
                  disabled={busy}
                  onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                >
                  <X aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="edit-fork-warning" role="note">
          分叉不会恢复文件，项目文件夹保持当前状态。
        </p>
        {error !== null ? (
          <p className="edit-fork-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="edit-fork-actions">
          <button type="button" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="edit-fork-submit"
            disabled={busy || empty}
            onClick={() => onSubmit(text.trim(), images)}
          >
            {busy ? '正在分叉…' : '分叉并发送'}
          </button>
        </div>
      </section>
    </div>
  );
}
