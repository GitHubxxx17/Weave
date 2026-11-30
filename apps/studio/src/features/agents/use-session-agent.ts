import { useCallback, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { fetchAgents, selectSessionAgent } from './agent-api.js';
import { defaultAgentId, type AgentList, type AgentSummary } from './agent-types.js';

const lastAgentKey = 'weave.studio.lastAgent.v1';
const agentIdSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** The Agent chosen most recently; a new Session starts with it. */
export function readLastAgentId(): string {
  try {
    const parsed = agentIdSchema.safeParse(globalThis.localStorage?.getItem(lastAgentKey));
    return parsed.success ? parsed.data : defaultAgentId;
  } catch {
    return defaultAgentId;
  }
}
function writeLastAgentId(agentId: string): void {
  try {
    globalThis.localStorage?.setItem(lastAgentKey, agentId);
  } catch {
    // The choice still applies to this Session.
  }
}

export interface SessionAgentState {
  /** Agents available in the active Project, as the Server lists them. */
  readonly agents: readonly AgentSummary[];
  readonly invalid: AgentList['invalid'];
  /** `weave` or a custom Agent id that is in `agents`. */
  readonly selectedId: string;
  /** The custom Agent in use, or undefined for the default Agent. */
  readonly selected: AgentSummary | undefined;
  readonly error: string | null;
  /** Chooses the Agent of the active Session (or of the next new Session). */
  select(agentId: string): void;
  /** Writes the choice made before a Session existed to the Session that now carries it. */
  rememberFor(sessionId: string, agentId: string): void;
  reload(): void;
}

/**
 * The Agent of the active Session.
 *
 * The Session's own `agent.selected` fact wins; a Session without one (and the
 * draft before a Session exists) uses the Agent chosen most recently. An id the
 * Server no longer lists falls back to the default Agent, so a deleted Agent
 * never blocks sending.
 */
export function useSessionAgent(options: {
  readonly projectId: string;
  readonly sessionId: string;
  /** `agentId` from the Session detail; undefined when the Session never chose one. */
  readonly sessionAgentId: string | undefined;
  /** Whether the Session detail has been loaded, so `sessionAgentId` is known. */
  readonly sessionKnown: boolean;
}): SessionAgentState {
  const { projectId, sessionId, sessionAgentId, sessionKnown } = options;
  const [list, setList] = useState<AgentList>({ agents: [], invalid: [] });
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [local, setLocal] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    const controller = new AbortController();
    fetchAgents(projectId === '' ? undefined : projectId, controller.signal)
      .then((next) => {
        setList(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : '读取 Agent 列表失败');
      });
    return () => controller.abort();
  }, [projectId, reloadKey]);

  const wanted =
    local[sessionId] ??
    (sessionId !== '' && sessionKnown ? (sessionAgentId ?? undefined) : undefined) ??
    readLastAgentId();
  const selected = list.agents.find((agent) => agent.id === wanted);
  const selectedId = selected === undefined ? defaultAgentId : selected.id;

  const rememberFor = useCallback((target: string, agentId: string): void => {
    setLocal((current) => {
      const { '': _draft, ...rest } = current;
      void _draft;
      return { ...(target === '' ? current : rest), [target]: agentId };
    });
    if (target === '') return;
    void selectSessionAgent(target, agentId).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '保存 Agent 选择失败');
    });
  }, []);

  const select = useCallback(
    (agentId: string): void => {
      writeLastAgentId(agentId);
      rememberFor(sessionId, agentId);
    },
    [rememberFor, sessionId],
  );

  return useMemo(
    () => ({
      agents: list.agents,
      invalid: list.invalid,
      selectedId,
      selected,
      error,
      select,
      rememberFor,
      reload: () => setReloadKey((key) => key + 1),
    }),
    [error, list, rememberFor, select, selected, selectedId],
  );
}
