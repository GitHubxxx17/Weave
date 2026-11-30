import { describe, expect, it } from 'vitest';

// jsdom 不做布局，这里直接检查样式规则，防止窄窗口覆盖层与子任务区高度上限被改回去。
const sources = import.meta.glob<string>(
  ['../src/app/app.css', '../src/features/tasks/task-panel.css'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

function source(name: string): string {
  const entry = Object.entries(sources).find(([path]) => path.endsWith(name));
  if (entry === undefined) throw new Error(`找不到 ${name}`);
  return entry[1];
}

describe('窄窗口布局样式', () => {
  const css = source('app.css');
  const narrowStart = css.indexOf('@media (max-width: 1179.98px) {');

  it('1180px 以下右侧面板是固定定位的覆盖层，不占网格列', () => {
    expect(narrowStart).toBeGreaterThan(-1);
    const block = css.slice(narrowStart, css.indexOf('@media (max-width: 960px)', narrowStart));
    expect(block).toMatch(
      /\.studio-shell\s*\{\s*grid-template-columns:\s*60px 228px minmax\(0, 1fr\);/,
    );
    expect(block).toMatch(/\.activity-panel\s*\{[^}]*position:\s*fixed;/);
    expect(block).toMatch(/\.activity-panel-scrim\s*\{[^}]*position:\s*fixed;/);
  });

  it('Desktop 窗口样式在 1180px 以下同样不保留右侧面板列', () => {
    expect(css).toMatch(
      /@media \(max-width: 1179\.98px\) \{\s*\[data-window-chrome='hidden-inset'\] \.studio-shell \{\s*grid-template-columns: 76px 228px minmax\(0, 1fr\);/,
    );
  });

  it('子任务区最高占对话区的 40%，超出部分在区内滚动', () => {
    const rule = /\.task-disclosure \{([^}]*)\}/.exec(source('task-panel.css'))?.[1] ?? '';
    expect(rule).toMatch(/max-height:\s*min\(40%,\s*420px\);/);
    expect(rule).toMatch(/overflow:\s*auto;/);
  });
});
