import { SdkError, SdkErrorCode, type Client } from '@modelcontextprotocol/client';
import { McpClientError } from './errors.js';
import { MCP_LIMITS } from './limits.js';
import type {
  McpResourceContent,
  McpResourceSnapshot,
  McpResourceTemplateSnapshot,
} from './types.js';

function clampText(value: string | undefined, maxBytes: number): string | undefined {
  if (value === undefined) return undefined;
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let end = Math.min(value.length, maxBytes);
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) end--;
  return value.slice(0, end);
}

function optional<K extends string>(
  key: K,
  value: string | undefined,
): { readonly [P in K]?: string } {
  return value === undefined || value === '' ? {} : ({ [key]: value } as { [P in K]?: string });
}

export interface RequestScope {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

/** Lists resources and templates with fixed page, count and size limits. */
export async function listResourceCatalog(
  client: Client,
  scope: () => RequestScope,
): Promise<{
  readonly resources: readonly McpResourceSnapshot[];
  readonly templates: readonly McpResourceTemplateSnapshot[];
}> {
  const resources: McpResourceSnapshot[] = [];
  const templates: McpResourceTemplateSnapshot[] = [];
  const capabilities = client.getServerCapabilities()?.resources;
  if (capabilities === undefined) return { resources, templates };
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MCP_LIMITS.maxCatalogPages; page++) {
    const current = scope();
    const result = await client.listResources(cursor === undefined ? {} : { cursor }, {
      signal: current.signal,
      timeout: current.timeoutMs,
    });
    for (const item of result.resources) {
      if (
        resources.length >= MCP_LIMITS.maxResources ||
        Buffer.byteLength(item.uri, 'utf8') > MCP_LIMITS.maxResourceUriBytes ||
        seen.has(item.uri)
      )
        continue;
      seen.add(item.uri);
      resources.push(
        Object.freeze({
          uri: item.uri,
          name: clampText(item.name, MCP_LIMITS.maxResourceNameBytes) ?? item.uri,
          ...optional('description', clampText(item.description, MCP_LIMITS.maxDescriptionBytes)),
          ...optional('mimeType', clampText(item.mimeType, 128)),
          ...(typeof item.size === 'number' ? { size: item.size } : {}),
        }),
      );
    }
    if (result.nextCursor === undefined || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  cursor = undefined;
  try {
    for (let page = 0; page < MCP_LIMITS.maxCatalogPages; page++) {
      const current = scope();
      const result = await client.listResourceTemplates(cursor === undefined ? {} : { cursor }, {
        signal: current.signal,
        timeout: current.timeoutMs,
      });
      for (const item of result.resourceTemplates) {
        if (
          templates.length >= MCP_LIMITS.maxResourceTemplates ||
          Buffer.byteLength(item.uriTemplate, 'utf8') > MCP_LIMITS.maxResourceUriBytes
        )
          continue;
        templates.push(
          Object.freeze({
            uriTemplate: item.uriTemplate,
            name: clampText(item.name, MCP_LIMITS.maxResourceNameBytes) ?? item.uriTemplate,
            ...optional('description', clampText(item.description, MCP_LIMITS.maxDescriptionBytes)),
            ...optional('mimeType', clampText(item.mimeType, 128)),
          }),
        );
      }
      if (result.nextCursor === undefined || result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
  } catch (error) {
    // Templates are optional; a service that does not implement them still lists resources.
    if (scope().signal.aborted) throw error;
  }
  return { resources, templates };
}

/** Reads one resource. Binary payloads are reduced to their byte length. */
export async function readResourceContents(
  client: Client,
  uri: string,
  scope: RequestScope,
): Promise<readonly McpResourceContent[]> {
  if (client.getServerCapabilities()?.resources === undefined)
    throw new McpClientError('mcp-call-failed');
  if (uri.length === 0 || Buffer.byteLength(uri, 'utf8') > MCP_LIMITS.maxResourceUriBytes)
    throw new McpClientError('mcp-invalid-input');
  let result;
  try {
    result = await client.readResource({ uri }, { signal: scope.signal, timeout: scope.timeoutMs });
  } catch (error) {
    if (scope.signal.aborted) throw scope.signal.reason;
    if (error instanceof SdkError && error.code === SdkErrorCode.InvalidResult)
      throw new McpClientError('mcp-invalid-result');
    throw new McpClientError('mcp-call-failed');
  }
  const contents: McpResourceContent[] = [];
  let bytes = 0;
  for (const item of result.contents) {
    if ('text' in item && typeof item.text === 'string') {
      bytes += Buffer.byteLength(item.text, 'utf8');
      contents.push({
        kind: 'text',
        uri: item.uri,
        ...optional('mimeType', clampText(item.mimeType, 128)),
        text: item.text,
      });
    } else if ('blob' in item && typeof item.blob === 'string') {
      const padding = item.blob.endsWith('==') ? 2 : item.blob.endsWith('=') ? 1 : 0;
      contents.push({
        kind: 'binary',
        uri: item.uri,
        ...optional('mimeType', clampText(item.mimeType, 128)),
        byteLength: Math.max(0, Math.floor((item.blob.length * 3) / 4) - padding),
      });
    } else throw new McpClientError('mcp-invalid-result');
    if (bytes > MCP_LIMITS.maxResourceReadBytes) throw new McpClientError('mcp-invalid-result');
  }
  return contents;
}
