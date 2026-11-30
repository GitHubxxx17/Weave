import { describe, expect, it } from 'vitest';
import css from '../src/app/app.css?raw';

describe('设置页说明文字颜色', () => {
  it('强调色的小标题规则只作用于没有 class 的段落，带 class 的说明、提示、错误保留自己的颜色', () => {
    expect(css).toMatch(
      /\.product-view-content p:not\(\[class\]\)\s*\{[^}]*color:\s*var\(--accent\)/,
    );
    expect(css).not.toMatch(/\.product-view-content p\s*\{/);
  });

  it('钩子表单的说明使用次要文字颜色', () => {
    expect(css).toMatch(/\.project-dialog-note\s*\{[^}]*color:\s*var\(--muted\)/);
  });
});
