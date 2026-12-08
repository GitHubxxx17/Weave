import { describe, expect, it } from 'vitest';

// jsdom 不做布局，这里直接检查样式规则，防止窄对话区下输入框底栏文字再被挤成竖排。
const sources = import.meta.glob<string>(
  ['../src/app/app.css', '../src/features/agents/agents.css'],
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

/** 取某选择器最后一次出现的声明块（选择器须独占一条规则的开头）。 */
function block(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'g'))];
  return matches.map((match) => match[1] ?? '').join('\n');
}

describe('输入框底栏窄宽度样式', () => {
  const css = source('app.css');

  it.each(['.permission-button', '.model-button', '.composer-context', '.send-button-insert'])(
    '%s 内文字不折行',
    (selector) => {
      expect(block(css, selector)).toMatch(/white-space:\s*nowrap;/);
    },
  );

  it('模型名与 Agent 名可收缩并显示省略号，推理档位保持完整', () => {
    expect(block(css, '.model-button')).toMatch(/min-width:\s*0;/);
    const label = block(css, '.model-button-label');
    expect(label).toMatch(/min-width:\s*2\.4rem;/);
    expect(label).toMatch(/overflow:\s*hidden;/);
    expect(label).toMatch(/text-overflow:\s*ellipsis;/);
    expect(block(css, '.model-button-strength')).toMatch(/flex-shrink:\s*0;/);
    const agent = source('agents.css');
    expect(block(agent, '.agent-button-label')).toMatch(/text-overflow:\s*ellipsis;/);
    expect(css).toMatch(
      /\.composer-tools \.menu-anchor:has\(\.agent-button\)[^{]*\{\s*min-width:\s*calc\(/,
    );
  });

  it('Agent 名与模型名收缩时各有保底宽度，不再被压成一个字', () => {
    expect(block(css, '.model-button-label')).toMatch(/min-width:\s*2\.4rem;/);
    expect(block(source('agents.css'), '.agent-button-label')).toMatch(/min-width:\s*2\.24rem;/);
    expect(block(css, '.composer-controls .menu-anchor:has(.model-button)')).toMatch(
      /min-width:\s*calc\(56px \+ 2\.4rem\);/,
    );
    // 左右两组各有保底宽度，Agent 按钮不会溢出到右组上
    expect(block(css, '.composer-tools')).toMatch(/min-width:\s*calc\(/);
    expect(block(css, '.composer-controls')).toMatch(/min-width:\s*calc\(/);
  });

  it('底栏左右两组可收缩，发送、附件与权限模式不被挤压', () => {
    expect(block(css, '.composer-tools,\n.composer-controls')).toMatch(/min-width:\s*0;/);
    expect(css).toMatch(
      /\.composer-tool-button,\s*\.send-button,\s*\.send-button-insert \{\s*flex-shrink:\s*0;/,
    );
    expect(css).toMatch(/\.composer-tools \.menu-anchor:not\(:has\(\.agent-button\)\)/);
  });

  it('输入框不足 520px 收起上下文进度条，不足 400px 整个隐藏', () => {
    expect(block(css, '.composer-box')).toMatch(/container-type:\s*inline-size;/);
    expect(css).toMatch(
      /@container composer-box \(max-width: 519\.98px\) \{\s*\.composer-context-track \{\s*display:\s*none;/,
    );
    expect(css).toMatch(
      /@container composer-box \(max-width: 399\.98px\) \{\s*\.composer-context \{\s*display:\s*none;/,
    );
  });

  it('运行状态文字单行省略', () => {
    const status = block(css, '.execution-connection-status');
    expect(status).toMatch(/white-space:\s*nowrap;/);
    expect(status).toMatch(/text-overflow:\s*ellipsis;/);
  });
});
