export interface McpToolSnapshot {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: Readonly<Record<string, unknown>>;
}

export interface McpValidationResult {
  readonly valid: boolean;
  readonly issue?: string;
}

export interface McpContentBlock {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface McpCallResult {
  readonly content: readonly McpContentBlock[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface McpConnection {
  readonly tools: readonly McpToolSnapshot[];
  readonly stderrBytes: number;
  validateInput(toolName: string, input: unknown): McpValidationResult;
  callTool(
    name: string,
    input: Readonly<Record<string, unknown>>,
    options: { readonly signal: AbortSignal },
  ): Promise<McpCallResult>;
  /** Resources listed by the service; empty when it does not offer any. */
  readonly resources?: readonly McpResourceSnapshot[];
  readonly resourceTemplates?: readonly McpResourceTemplateSnapshot[];
  /** Reads one resource; binary content is reported by size only. */
  readResource?(
    uri: string,
    options: { readonly signal: AbortSignal },
  ): Promise<readonly McpResourceContent[]>;
  /** Re-lists resources, for example after a list-changed notification. */
  refreshResources?(options: { readonly signal: AbortSignal }): Promise<void>;
  /** Prompt templates listed by the service; empty when it offers none. */
  readonly prompts?: readonly McpPromptSnapshot[];
  /** Runs `prompts/get`; the result keeps text and reports other content by type only. */
  getPrompt?(
    name: string,
    args: Readonly<Record<string, string>>,
    options: { readonly signal: AbortSignal },
  ): Promise<McpPromptResult>;
  close(): Promise<void>;
}

/** Resolved launch parameters; the host must authorize these before calling. */
export interface ConnectMcpOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly onStale?: () => void;
  readonly onClosed?: () => void;
  /** Called after the resource list was refreshed because the service reported a change. */
  readonly onResourcesChanged?: () => void;
  /** Called after the prompt list was refreshed because the service reported a change. */
  readonly onPromptsChanged?: () => void;
  /** Per-call timeout in milliseconds, 1 s to 10 min. Defaults to 120 s. */
  readonly callTimeoutMs?: number;
}

/** Resolved Streamable HTTP parameters; the host must authorize these before calling. */
export interface ConnectMcpHttpOptions {
  readonly url: string;
  /** Resolved header values. They are secrets and are never logged or copied into errors. */
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly onStale?: () => void;
  readonly onClosed?: () => void;
  /** Called after the resource list was refreshed because the service reported a change. */
  readonly onResourcesChanged?: () => void;
  /** Called after the prompt list was refreshed because the service reported a change. */
  readonly onPromptsChanged?: () => void;
  /** Per-call timeout in milliseconds, 1 s to 10 min. Defaults to 120 s. */
  readonly callTimeoutMs?: number;
}

export interface McpResourceSnapshot {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly size?: number;
}

export interface McpResourceTemplateSnapshot {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/** One content item of `resources/read`; binary payloads keep only their size. */
export type McpResourceContent =
  | {
      readonly kind: 'text';
      readonly uri: string;
      readonly mimeType?: string;
      readonly text: string;
    }
  | {
      readonly kind: 'binary';
      readonly uri: string;
      readonly mimeType?: string;
      readonly byteLength: number;
    };

export interface McpPromptArgumentSnapshot {
  readonly name: string;
  readonly description?: string;
  readonly required?: true;
}

export interface McpPromptSnapshot {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments: readonly McpPromptArgumentSnapshot[];
}

export interface McpPromptResult {
  readonly description?: string;
  readonly messages: readonly {
    readonly role: 'user' | 'assistant';
    readonly parts: readonly (
      | { readonly type: 'text'; readonly text: string }
      | { readonly type: 'other'; readonly kind: string }
    )[];
  }[];
}
