// @vitest-environment jsdom
import css from '../src/features/conversation/conversation-window.css?raw';
import { describe, expect, it, vi } from 'vitest';
import { remeasureMountedRows } from '../src/features/conversation/conversation-timeline.js';

describe('remeasureMountedRows', () => {
  it('measures every mounted row again after the size cache was cleared', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<article data-index="3"></article><article data-index="4"></article><p></p>';
    const measure = vi.fn();
    remeasureMountedRows(container, measure);
    expect(measure).toHaveBeenCalledTimes(2);
    expect(measure.mock.calls.map(([row]) => (row as HTMLElement).dataset.index)).toEqual([
      '3',
      '4',
    ]);
  });
});

describe('conversation window row styles', () => {
  it('wraps long words inside the row box', () => {
    const block = /\.conversation-window-row > \.timeline-content \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(block).toContain('overflow-wrap: anywhere');
  });
});
