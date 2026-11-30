function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether `uri` is an expansion of the RFC 6570 `template` a service listed. Only the simple
 * forms are matched: `{var}` (one path segment), `{+var}` (reserved, may contain `/`), and the
 * query forms `{?a,b}` and `{&a,b}`. Templates using other operators never match, so an
 * unsupported template cannot widen what the Agent may read.
 */
export function matchesResourceTemplate(template: string, uri: string): boolean {
  if (template.length > 2048 || uri.length > 2048) return false;
  let pattern = '';
  let last = 0;
  for (const match of template.matchAll(/\{([^{}]*)\}/g)) {
    pattern += escapeRegExp(template.slice(last, match.index));
    last = match.index + match[0].length;
    const expression = match[1]!;
    const operator = /^[+#./;?&]/.test(expression) ? expression[0] : '';
    const names = (operator === '' ? expression : expression.slice(1)).split(',');
    if (names.some((name) => !/^[A-Za-z0-9_%.]+(?::\d{1,4}|\*)?$/.test(name))) return false;
    if (operator === '') pattern += '[^/?#]+';
    else if (operator === '+') pattern += '[^?#]+';
    else if (operator === '?' || operator === '&') pattern += '(?:[?&][^#]*)?';
    else return false;
  }
  pattern += escapeRegExp(template.slice(last));
  try {
    return new RegExp(`^${pattern}$`).test(uri);
  } catch {
    return false;
  }
}
