import { z } from 'zod';

import { runtimeApiUrl } from '../runtime/runtime-bridge.js';

/** A typed failure from the Studio Git client; `code` is the Server error code. */
export class GitApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitApiError';
  }
}

const entrySchema = z.object({
  path: z.string(),
  originalPath: z.string().optional(),
  /** Staged state letter, `.` when unchanged. */
  index: z.string(),
  /** Working-tree state letter, `.` when unchanged, `?` for untracked. */
  workTree: z.string(),
  kind: z.enum(['changed', 'untracked', 'conflicted']),
});

const statusSchema = z.discriminatedUnion('isRepository', [
  z.object({ isRepository: z.literal(false) }),
  z.object({
    isRepository: z.literal(true),
    branch: z.string().nullable(),
    head: z.string().nullable(),
    upstream: z.string().nullable(),
    ahead: z.number(),
    behind: z.number(),
    entries: z.array(entrySchema),
  }),
]);

const commitResultSchema = z.object({
  commit: z.string(),
  summary: z.string(),
  branch: z.string().nullable(),
});

const branchResultSchema = z.object({ branch: z.string() });

const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type GitStatusEntry = z.infer<typeof entrySchema>;
/** Response of `GET /projects/:id/git/status`. */
export type GitStatusResponse = z.infer<typeof statusSchema>;
export type GitRepositoryStatus = Extract<GitStatusResponse, { isRepository: true }>;
export type GitCommitResult = z.infer<typeof commitResultSchema>;

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit & { readonly body?: string },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(runtimeApiUrl(path), init);
  } catch (cause) {
    if (init.signal?.aborted === true) throw cause;
    throw new GitApiError('git-network', '无法连接到本地服务', 0);
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = errorSchema.safeParse(payload);
    throw new GitApiError(
      parsed.success ? parsed.data.error.code : 'git-failed',
      parsed.success ? parsed.data.error.message : '请求失败',
      response.status,
    );
  }
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new GitApiError('git-invalid', '响应格式不正确', response.status);
  }
  return result.data;
}

function projectPath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}/git/${suffix}`;
}

/** Reads the branch, upstream state and changed files of the project folder. */
export function fetchGitStatus(
  projectId: string,
  options?: { readonly signal?: AbortSignal },
): Promise<GitStatusResponse> {
  return request(projectPath(projectId, 'status'), statusSchema, {
    method: 'GET',
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
  });
}

/** Commits the given project-relative paths (every change when `paths` is omitted). */
export function commitGitChanges(
  projectId: string,
  input: { readonly message: string; readonly paths?: readonly string[] },
): Promise<GitCommitResult> {
  return request(projectPath(projectId, 'commit'), commitResultSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/** Creates a branch at HEAD and switches to it. */
export function createGitBranchRequest(projectId: string, name: string): Promise<string> {
  return request(projectPath(projectId, 'branches'), branchResultSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }).then((result) => result.branch);
}
