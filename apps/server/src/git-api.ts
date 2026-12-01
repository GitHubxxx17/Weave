import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { ProjectStore } from '@weave/workspace';
import {
  GitOperationError,
  cachedLoginShellEnvironment,
  commitGit,
  createGitBranch,
  defaultCommandShell,
  isGitRepository,
  maxGitCommitLimit,
  readGitCommitFileContents,
  readGitCommitFiles,
  readGitCommitPage,
  readGitStatus,
  type GitRunOptions,
} from '@weave/runtime';
import { isLoopbackAddress } from './storage-api.js';

/** Dependencies of the Git panel routes. */
export interface GitAppOptions {
  readonly projectStore?: ProjectStore | undefined;
  /** Base environment of Git commands; defaults to the login shell environment. */
  readonly gitEnvironment?: (() => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>) | undefined;
  /** Test seam: resolves the peer address of a request. Defaults to the Node connection info. */
  readonly gitRemoteAddress?: ((context: Context) => string | undefined) | undefined;
}

type ErrorStatus = 400 | 403 | 404 | 409 | 422 | 500 | 503 | 504;

const commitBodySchema = z.strictObject({
  message: z.string().min(1).max(10_000),
  paths: z.array(z.string().min(1).max(1000)).min(1).max(200).optional(),
});

const branchBodySchema = z.strictObject({ name: z.string().min(1).max(200) });

const logQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(maxGitCommitLimit).default(50),
  skip: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const commitFileQuerySchema = z.strictObject({
  path: z.string().min(1).max(1000),
  oldPath: z.string().min(1).max(1000).optional(),
});

function nodeRemoteAddress(context: Context): string | undefined {
  try {
    return getConnInfo(context).remote.address;
  } catch {
    return undefined;
  }
}

function gitErrorStatus(code: string): ErrorStatus {
  switch (code) {
    case 'git-invalid-argument':
    case 'invalid-request':
    case 'project-folder-invalid':
      return 400;
    case 'git-local-only':
      return 403;
    case 'workspace-project-not-found':
    case 'git-branch-not-found':
    case 'git-commit-not-found':
      return 404;
    case 'project-folder-unset':
    case 'git-not-repository':
    case 'git-nothing-to-commit':
    case 'git-dirty-worktree':
    case 'git-branch-exists':
      return 409;
    case 'git-command-failed':
      return 422;
    case 'git-unavailable':
    case 'session-service-unavailable':
      return 503;
    case 'git-timeout':
      return 504;
    default:
      return 500;
  }
}

function jsonError(context: Context, code: string, message: string): Response {
  return context.json({ error: { code, message } }, gitErrorStatus(code));
}

async function resolveFolder(context: Context, options: GitAppOptions): Promise<string | Response> {
  const store = options.projectStore;
  if (store === undefined) {
    return jsonError(context, 'session-service-unavailable', 'Workspace service is not available');
  }
  const projectId = context.req.param('projectId');
  if (projectId === undefined) {
    return jsonError(context, 'invalid-request', 'A projectId is required');
  }
  let project;
  try {
    project = await store.getProject(projectId);
  } catch {
    return jsonError(context, 'server-internal-error', 'Server request failed');
  }
  if (project === undefined) {
    return jsonError(context, 'workspace-project-not-found', 'Project was not found');
  }
  const folderPath = project.folderPath;
  if (folderPath === undefined) {
    return jsonError(context, 'project-folder-unset', 'Project has no folder set');
  }
  try {
    if (
      !isAbsolute(folderPath) ||
      folderPath.includes('\0') ||
      !(await stat(folderPath)).isDirectory()
    ) {
      throw new Error('not a directory');
    }
  } catch {
    return jsonError(
      context,
      'project-folder-invalid',
      'Project folder is not an existing directory',
    );
  }
  return folderPath;
}

function mapGitError(context: Context, error: unknown): Response {
  if (error instanceof GitOperationError) {
    return jsonError(context, error.code, error.message);
  }
  return jsonError(context, 'server-internal-error', 'Server request failed');
}

async function readJsonBody(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    return undefined;
  }
}

/**
 * Mounts the Studio Git panel routes.
 *
 * Reads follow the other project file routes. Writes run the user's own
 * action (no Agent Approval) but run Git hooks, which are arbitrary code, so
 * they are limited to loopback peers even when the Server listens on the LAN.
 * The global local request guard additionally rejects forged Host/Origin and
 * non-JSON bodies before these handlers run. Git is run by the shared Runtime
 * operations: no shell, fixed folder, filtered environment, no
 * `--amend`/`--no-verify`/push.
 */
export function registerGitRoutes(app: Hono, options: GitAppOptions): void {
  const remoteAddress = options.gitRemoteAddress ?? nodeRemoteAddress;
  const environment =
    options.gitEnvironment ?? (() => cachedLoginShellEnvironment(defaultCommandShell()));
  const runOptions = (context: Context, folder: string): GitRunOptions => ({
    cwd: folder,
    environment,
    signal: context.req.raw.signal,
  });

  app.get('/projects/:projectId/git/status', async (context) => {
    context.header('Cache-Control', 'no-store');
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    try {
      const git = runOptions(context, folder);
      if (!(await isGitRepository(git))) {
        return context.json({ isRepository: false });
      }
      return context.json({ isRepository: true, ...(await readGitStatus(git)) });
    } catch (error) {
      return mapGitError(context, error);
    }
  });

  app.get('/projects/:projectId/git/log', async (context) => {
    context.header('Cache-Control', 'no-store');
    const query = logQuerySchema.safeParse(context.req.query());
    if (!query.success) {
      return jsonError(context, 'invalid-request', 'limit must be 1..200 and skip >= 0');
    }
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    try {
      const git = runOptions(context, folder);
      if (!(await isGitRepository(git))) {
        return context.json({ isRepository: false });
      }
      return context.json({ isRepository: true, ...(await readGitCommitPage(git, query.data)) });
    } catch (error) {
      return mapGitError(context, error);
    }
  });

  app.get('/projects/:projectId/git/commits/:sha', async (context) => {
    context.header('Cache-Control', 'no-store');
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    try {
      const git = runOptions(context, folder);
      if (!(await isGitRepository(git))) {
        return context.json({ isRepository: false });
      }
      const result = await readGitCommitFiles(git, context.req.param('sha') ?? '');
      return context.json({ isRepository: true, ...result });
    } catch (error) {
      return mapGitError(context, error);
    }
  });

  app.get('/projects/:projectId/git/commits/:sha/file', async (context) => {
    context.header('Cache-Control', 'no-store');
    const query = commitFileQuerySchema.safeParse(context.req.query());
    if (!query.success) {
      return jsonError(context, 'invalid-request', 'A path is required');
    }
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    try {
      const git = runOptions(context, folder);
      if (!(await isGitRepository(git))) {
        return context.json({ isRepository: false });
      }
      const result = await readGitCommitFileContents(
        git,
        context.req.param('sha') ?? '',
        query.data.path,
        query.data.oldPath,
      );
      return context.json({ isRepository: true, path: query.data.path, ...result });
    } catch (error) {
      return mapGitError(context, error);
    }
  });

  const requireLocal = (context: Context): Response | undefined => {
    context.header('Cache-Control', 'no-store');
    if (!isLoopbackAddress(remoteAddress(context))) {
      return jsonError(context, 'git-local-only', 'Git 写操作只能在运行 Weave 的这台电脑上进行');
    }
    return undefined;
  };

  app.post('/projects/:projectId/git/commit', async (context) => {
    const denied = requireLocal(context);
    if (denied !== undefined) {
      return denied;
    }
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    const body = commitBodySchema.safeParse(await readJsonBody(context));
    if (!body.success) {
      return jsonError(context, 'invalid-request', 'message and optional paths are required');
    }
    try {
      const result = await commitGit(runOptions(context, folder), {
        message: body.data.message,
        ...(body.data.paths === undefined ? {} : { paths: body.data.paths }),
      });
      return context.json(result);
    } catch (error) {
      return mapGitError(context, error);
    }
  });

  app.post('/projects/:projectId/git/branches', async (context) => {
    const denied = requireLocal(context);
    if (denied !== undefined) {
      return denied;
    }
    const folder = await resolveFolder(context, options);
    if (folder instanceof Response) {
      return folder;
    }
    const body = branchBodySchema.safeParse(await readJsonBody(context));
    if (!body.success) {
      return jsonError(context, 'invalid-request', 'A branch name is required');
    }
    try {
      const branch = await createGitBranch(runOptions(context, folder), body.data.name);
      return context.json({ branch });
    } catch (error) {
      return mapGitError(context, error);
    }
  });
}
