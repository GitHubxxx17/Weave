// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QueuedCopyDialog } from '../src/app/queued-copy-dialog.js';

// Studio 测试不引入 node:fs；用 Vite 的 import.meta.glob 以原始文本读取源码。
const tsxSources = import.meta.glob<string>('../src/**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const stylesheet = Object.values(
  import.meta.glob<string>('../src/**/*.css', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
).join('\n');

describe('dialog containers', () => {
  it('renders the queued copy dialog inside the shared backdrop', () => {
    const { container } = render(
      <QueuedCopyDialog
        copyRequest={{ snapshot: {} as never, owner: {} as never }}
        applyQueuedCopy={vi.fn()}
        setCopyRequest={vi.fn()}
      />,
    );
    expect(container.querySelector('.dialog-backdrop > .queue-copy-dialog')).not.toBeNull();
    expect(container.querySelector('.modal-backdrop')).toBeNull();
  });

  it('only uses backdrop, overlay and modal classes that the stylesheet defines', () => {
    const missing: string[] = [];
    for (const [file, source] of Object.entries(tsxSources)) {
      for (const match of source.matchAll(/className="([^"]+)"/g)) {
        for (const name of (match[1] ?? '').split(/\s+/)) {
          if (/(backdrop|overlay|modal)/.test(name) && !stylesheet.includes(`.${name}`)) {
            missing.push(`${file}: ${name}`);
          }
        }
      }
    }
    expect(Object.keys(tsxSources).length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });
});
