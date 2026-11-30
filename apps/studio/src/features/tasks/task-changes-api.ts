import { z } from 'zod';
import { runtimeApiUrl } from '../runtime/runtime-bridge.js';

// Mirrors the Server's task changes routes; Studio imports no Runtime package.
const fileSchema = z.strictObject({ path: z.string().min(1), status: z.string().min(1) });
const changesSchema = z.strictObject({
  taskId: z.uuid(),
  branch: z.string().min(1),
  projectId: z.string().min(1),
  files: z.array(fileSchema),
  filesTruncated: z.boolean(),
  diffStat: z.string(),
});
const diffSchema = z.strictObject({
  path: z.string().min(1),
  diff: z.string(),
  truncated: z.boolean(),
});
const appliedSchema = z.strictObject({
  status: z.literal('applied'),
  branch: z.string().min(1),
  files: z.array(fileSchema),
  filesTruncated: z.boolean(),
});
const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    conflicts: z.array(z.string()).optional(),
  }),
});

export type TaskChanges = z.infer<typeof changesSchema>;
export type TaskChangeFile = z.infer<typeof fileSchema>;
export type TaskChangesDiff = z.infer<typeof diffSchema>;
export type TaskChangesApplied = z.infer<typeof appliedSchema>;

export class TaskChangesApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly conflicts: readonly string[] = [],
  ) {
    super(message);
    this.name = 'TaskChangesApiError';
  }
}

function path(root: string, taskId: string, suffix: string): string {
  return `/sessions/${encodeURIComponent(root)}/tasks/${encodeURIComponent(taskId)}/${suffix}`;
}

async function readResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new TaskChangesApiError('task-changes-protocol', '改动响应格式无效');
  }
  if (!response.ok) {
    const failure = errorSchema.safeParse(body);
    if (failure.success)
      throw new TaskChangesApiError(
        failure.data.error.code,
        failure.data.error.message,
        failure.data.error.conflicts,
      );
    throw new TaskChangesApiError(`http-${response.status}`, '请求失败，请重试');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new TaskChangesApiError('task-changes-protocol', '改动响应格式无效');
  return parsed.data;
}

export async function getTaskChanges(
  root: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<TaskChanges> {
  const response = await fetch(runtimeApiUrl(path(root, taskId, 'changes')), {
    ...(signal === undefined ? {} : { signal }),
  });
  return readResponse(response, changesSchema);
}

export async function getTaskChangeDiff(
  root: string,
  taskId: string,
  file: string,
  signal?: AbortSignal,
): Promise<TaskChangesDiff> {
  const response = await fetch(
    runtimeApiUrl(`${path(root, taskId, 'changes')}?${new URLSearchParams({ path: file })}`),
    { ...(signal === undefined ? {} : { signal }) },
  );
  return readResponse(response, diffSchema);
}

async function postEmpty(root: string, taskId: string, suffix: string): Promise<Response> {
  return fetch(runtimeApiUrl(path(root, taskId, suffix)), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
}

export async function applyTaskChanges(root: string, taskId: string): Promise<TaskChangesApplied> {
  return readResponse(await postEmpty(root, taskId, 'apply'), appliedSchema);
}

export async function discardTaskChanges(root: string, taskId: string): Promise<void> {
  await readResponse(
    await postEmpty(root, taskId, 'discard'),
    z.strictObject({ status: z.literal('discarded'), taskId: z.uuid() }),
  );
}
