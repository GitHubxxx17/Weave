import { MCP_LIMITS } from './limits.js';

const loopbackHosts: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Remote MCP addresses must be `https://`. Plain `http://` is accepted only for loopback
 * hosts. Embedded credentials and fragments are refused so secrets cannot hide in the URL.
 * Returns the parsed URL, or undefined when the address is not allowed.
 */
export function parseMcpHttpUrl(value: string): URL | undefined {
  if (Buffer.byteLength(value, 'utf8') > MCP_LIMITS.maxHttpUrlBytes) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '' || url.hostname === '')
    return undefined;
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && loopbackHosts.has(url.hostname)) return url;
  return undefined;
}

/** Request headers the transport owns; a caller may not set them. */
const reservedHeaders: ReadonlySet<string> = new Set([
  'accept',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'host',
  'keep-alive',
  'last-event-id',
  'mcp-protocol-version',
  'mcp-session-id',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function isAllowedMcpHeaderName(name: string): boolean {
  return /^[A-Za-z0-9-]{1,64}$/.test(name) && !reservedHeaders.has(name.toLowerCase());
}

/** Header values are visible ASCII plus space and tab; no control characters or line breaks. */
export function isAllowedMcpHeaderValue(value: string): boolean {
  return value.length <= 4096 && /^[\t\x20-\x7e]*$/.test(value);
}
