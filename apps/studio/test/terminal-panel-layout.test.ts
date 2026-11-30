import { describe, expect, it } from 'vitest';

// jsdom 不做布局，这里直接检查样式规则，防止终端面板的高度回到随内容增长。
const sources = import.meta.glob<string>('../src/app/app.css', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const css = Object.values(sources)[0] ?? '';

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (match === null) throw new Error(`app.css 里找不到 ${selector}`);
  return match[1] ?? '';
}

describe('终端面板布局', () => {
  it('面板把唯一一行固定为自身高度并裁掉溢出，避免 fit 与容器高度互相撑大', () => {
    const panel = ruleBody('.terminal-panel');
    expect(panel).toMatch(/grid-template-rows:\s*minmax\(0,\s*1fr\);/);
    expect(panel).toMatch(/overflow:\s*hidden;/);
  });

  it('终端容器允许收缩到面板高度以内', () => {
    expect(ruleBody('.terminal-surface')).toMatch(/min-height:\s*0;/);
  });
});
