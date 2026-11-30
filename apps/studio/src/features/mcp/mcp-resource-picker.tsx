import { Database } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';

import {
  executionContextKey,
  maxMcpResourcesPerMessage,
  type ExecutionContext,
} from '../file-context/execution-context-types.js';
import { fetchMcpCatalog } from './mcp-api.js';
import type { McpServerRecord } from './mcp-types.js';

import './mcp-resource-picker.css';

interface ResourceServer {
  readonly id: string;
  readonly label: string;
  readonly resources: readonly { readonly uri: string; readonly name: string }[];
}

/** Connected services that currently list at least one resource. */
function resourceServers(servers: readonly McpServerRecord[]): readonly ResourceServer[] {
  return servers.flatMap((server) =>
    server.state === 'loaded' && (server.resources ?? []).length > 0
      ? [
          {
            id: server.config.id,
            label: server.config.label,
            resources: (server.resources ?? []).map(({ uri, name }) => ({ uri, name })),
          },
        ]
      : [],
  );
}

/**
 * "添加 MCP 资源" entry of the composer "+" menu. The list is read from `/mcp` each time the
 * menu opens, so it reflects the services connected right now. Only the service id and URI
 * enter the request; the Server reads the content when it accepts the message.
 */
export function McpResourceMenuItem({
  contexts,
  disabled,
  onAdd,
}: {
  readonly contexts: readonly ExecutionContext[];
  readonly disabled: boolean;
  readonly onAdd: (context: ExecutionContext) => void;
}): ReactElement {
  const [servers, setServers] = useState<readonly ResourceServer[] | 'unknown' | undefined>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchMcpCatalog(controller.signal)
      .then((snapshot) => setServers(resourceServers(snapshot.servers)))
      .catch(() => {
        if (!controller.signal.aborted) setServers('unknown');
      });
    return () => controller.abort();
  }, []);
  const selected = new Set(contexts.map(executionContextKey));
  const count = contexts.filter(({ kind }) => kind === 'mcp-resource').length;
  const full = count >= maxMcpResourcesPerMessage;
  const available = Array.isArray(servers) && servers.length > 0;
  const hint =
    servers === undefined
      ? '读取中…'
      : servers === 'unknown'
        ? '无法读取 MCP 服务'
        : !available
          ? '没有提供资源的已连接服务'
          : full
            ? `最多 ${String(maxMcpResourcesPerMessage)} 个`
            : undefined;
  return (
    <>
      <button
        type="button"
        role="menuitem"
        aria-haspopup="true"
        aria-expanded={open}
        disabled={disabled || !available || full}
        title={hint}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="menu-icon">
          <Database aria-hidden="true" />
        </span>
        添加 MCP 资源
        {hint === undefined ? null : <small className="menu-hint">{hint}</small>}
      </button>
      {open && Array.isArray(servers) ? (
        <div className="mcp-resource-picker" role="group" aria-label="MCP 资源">
          <p className="mcp-resource-picker-note">内容来自第三方服务，发送时读取一次，不可信。</p>
          {servers.map((server) => (
            <div key={server.id} className="mcp-resource-picker-server">
              <strong>{server.label}</strong>
              {server.resources.map((resource: ResourceServer['resources'][number]) => {
                const context: ExecutionContext = {
                  kind: 'mcp-resource',
                  serverId: server.id,
                  uri: resource.uri,
                };
                const chosen = selected.has(executionContextKey(context));
                return (
                  <button
                    type="button"
                    role="menuitem"
                    key={resource.uri}
                    disabled={chosen || full}
                    title={resource.uri}
                    onClick={() => onAdd(context)}
                  >
                    <span className="mcp-resource-picker-name">{resource.name}</span>
                    <code>{resource.uri}</code>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
