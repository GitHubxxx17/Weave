import { describe, expect, it } from 'vitest';
import { matchesResourceTemplate } from '../src/mcp-resource-uri.js';

describe('MCP resource templates', () => {
  it.each([
    ['file:///docs/{name}.md', 'file:///docs/guide.md', true],
    ['file:///docs/{name}.md', 'file:///docs/sub/guide.md', false],
    ['file:///docs/{name}.md', 'file:///docs/guide.md/../../etc', false],
    ['file:///docs/{+path}', 'file:///docs/a/b/c.md', true],
    ['file:///docs/{+path}', 'file:///other/a.md', false],
    ['db://rows/{id}{?limit,offset}', 'db://rows/7', true],
    ['db://rows/{id}{?limit,offset}', 'db://rows/7?limit=5', true],
    ['db://rows/{id}{?limit,offset}', 'db://other/7', false],
    ['mem://{a}/{b}', 'mem://x/y', true],
    ['mem://{a}/{b}', 'mem://x', false],
    ['a.b://{x}', 'aXb://1', false],
  ])('%s against %s is %s', (template, uri, expected) => {
    expect(matchesResourceTemplate(template, uri)).toBe(expected);
  });

  it('never matches templates with unsupported operators or malformed expressions', () => {
    expect(matchesResourceTemplate('x://{/path*}', 'x://a')).toBe(false);
    expect(matchesResourceTemplate('x://{#frag}', 'x://a')).toBe(false);
    expect(matchesResourceTemplate('x://{bad name}', 'x://a')).toBe(false);
    expect(matchesResourceTemplate('x://{a}', `x://${'a'.repeat(3000)}`)).toBe(false);
  });
});
