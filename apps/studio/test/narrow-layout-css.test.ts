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

  it('导航文字不换行，1180px 以下缩小字号让四个汉字放进 60px 导航列', () => {
    const base = /\.workspace-nav-button small \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(base).toMatch(/white-space:\s*nowrap;/);
    expect(css).toMatch(
      /@media \(max-width: 1180px\) \{\s*\.workspace-nav-button small \{\s*font-size:\s*0\.58rem;/,
    );
  });

  it('面板标签栏横向滚动并在被截断的一侧显示渐隐，不拦截点击', () => {
    const list = /\.panel-tablist \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(list).toMatch(/overflow-x:\s*auto;/);
    const fade = /\.panel-tablist-frame::before,\s*\.panel-tablist-frame::after \{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(fade).toMatch(/pointer-events:\s*none;/);
    expect(css).toMatch(
      /\.panel-tablist-frame\[data-fade-start\]::before,\s*\.panel-tablist-frame\[data-fade-end\]::after \{\s*opacity:\s*1;/,
    );
  });

  it('子任务区最高占对话区的 40%，超出部分在区内滚动', () => {
    const rule = /\.task-disclosure \{([^}]*)\}/.exec(source('task-panel.css'))?.[1] ?? '';
    expect(rule).toMatch(/max-height:\s*min\(40%,\s*420px\);/);
    expect(rule).toMatch(/overflow:\s*auto;/);
  });
});
