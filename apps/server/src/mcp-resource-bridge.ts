import type { McpResourcePort } from '@weave/plugin-builtins';
import { AgentExecutionError, type McpResourceReader } from '@weave/runtime';
import {
  McpPromptError,
  McpResourceError,
  type McpPromptApi,
  type McpResourceReadout,
} from './mcp-source.js';

type ReadResource = (
  serverId: string,
  uri: string,
  signal: AbortSignal,
) => Promise<McpResourceReadout>;

/**
 * Connects the MCP source, which is created late during composition, to the two readers that
 * exist earlier: the `read_mcp_resource` tool and the composer context capture.
 */
export interface McpResourceBridge {
  /** Called once by the MCP source with its reader. */
  bind(read: ReadResource): void;
  /** Called once by the MCP source with its prompt reader. */
  bindPrompts(api: McpPromptApi): void;
  /** Prompts of connected services and `prompts/get`; empty and unavailable until bound. */
  readonly prompts: McpPromptApi;
  /** Port for the `read_mcp_resource` tool. */
  readonly port: McpResourcePort;
  /** Reader for composer contexts captured at execution acceptance. */
  readonly reader: McpResourceReader;
}

export function createMcpResourceBridge(): McpResourceBridge {
  let read: ReadResource | undefined;
  let promptApi: McpPromptApi | undefined;
  const call: ReadResource = (serverId, uri, signal) => {
    if (read === undefined) return Promise.reject(new McpResourceError('mcp-resource-unavailable'));
    return read(serverId, uri, signal);
  };
  return {
    bind(next) {
      read = next;
    },
    bindPrompts(api) {
      promptApi = api;
    },
    prompts: {
      list: () => promptApi?.list() ?? [],
      get: (serverId, name, args, signal) =>
        promptApi === undefined
          ? Promise.reject(new McpPromptError('mcp-prompt-unavailable'))
          : promptApi.get(serverId, name, args, signal),
    },
    port: {
      async read(serverId, uri, options) {
        const result = await call(serverId, uri, options.signal);
        return {
          serverLabel: result.serverLabel,
          contents: result.contents,
          redactValues: result.redactValues,
        };
      },
    },
    reader: async (serverId, uri, signal) => {
      try {
        const result = await call(serverId, uri, signal);
        return {
          serverLabel: result.serverLabel,
          ...(result.name === undefined ? {} : { name: result.name }),
          ...(result.mimeType === undefined ? {} : { mimeType: result.mimeType }),
          contents: result.contents.map((item) =>
            item.kind === 'text'
              ? { kind: 'text' as const, text: item.text }
              : {
                  kind: 'binary' as const,
                  byteLength: item.byteLength,
                  ...(item.mimeType === undefined ? {} : { mimeType: item.mimeType }),
                },
          ),
        };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof McpResourceError)
          throw new AgentExecutionError('execution-context-mcp-unavailable', error.message);
        throw new AgentExecutionError(
          'execution-context-mcp-unavailable',
          'The MCP resource could not be read.',
        );
      }
    },
  };
}
