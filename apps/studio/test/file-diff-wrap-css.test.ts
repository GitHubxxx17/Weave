import { describe, expect, it } from 'vitest';

// jsdom 不做布局。@git-diff-view 在每个代码行上写行内 `word-break: break-all`，
// 只能靠 !important 覆盖；这里守护覆盖规则，防止 Diff 再把单词从中间断开。
const sources = import.meta.glob<string>(['../src/app/app.css'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

function css(): string {
  const entry = Object.values(sources)[0];
  if (entry === undefined) throw new Error('找不到 app.css');
  return entry;
}

function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...css().matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, 'g'))];
  return matches.map((match) => match[1] ?? '').join('\n');
}

describe('Diff 代码行换行样式', () => {
  const rule = block('.file-diff .diff-line-content-item');

  it('覆盖库的行内 break-all，优先在空白和标点处换行', () => {
    expect(rule).not.toBe('');
    expect(rule).toMatch(/word-break:\s*normal\s*!important/);
    expect(rule).toMatch(/white-space:\s*pre-wrap\s*!important/);
    expect(rule).not.toMatch(/break-all|anywhere/);
  });

  it('超长单个 token 仍可在必要时断开', () => {
    expect(rule).toMatch(/overflow-wrap:\s*break-word\s*!important/);
  });
});
