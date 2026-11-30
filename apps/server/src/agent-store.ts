import type { DatabaseSync } from 'node:sqlite';
import { agentDefinitionSchema, type AgentDefinition } from '@weave/protocol';
import { openSharedDatabase } from './sqlite-busy-timeout.js';

/**
 * Stable errors of the user-level Agent store.
 * `agent-exists` and `agent-not-found` are conflicts of the request with stored state.
 */
export type AgentStoreErrorCode = 'agent-exists' | 'agent-not-found';

export class AgentStoreError extends Error {
  constructor(
    readonly code: AgentStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AgentStoreError';
  }
}

/**
 * User-level Agent definitions. They are user configuration, so a row is updated
 * in place (ADR 0005 amendment 2026-11-24); Session history only records which
 * Agent and which definition digest a Turn used.
 */
export interface AgentStore {
  list(): readonly AgentDefinition[];
  get(id: string): AgentDefinition | undefined;
  create(definition: AgentDefinition): void;
  update(definition: AgentDefinition): void;
  remove(id: string): void;
}

const createTableSql = `
  CREATE TABLE IF NOT EXISTS custom_agents (
    id TEXT NOT NULL PRIMARY KEY,
    definition_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

function readDefinition(row: unknown): AgentDefinition | undefined {
  const json = (row as { readonly definition_json?: unknown }).definition_json;
  if (typeof json !== 'string') return undefined;
  try {
    const parsed = agentDefinitionSchema.safeParse(JSON.parse(json));
    // A row that no longer validates is ignored instead of widening what an Agent may do.
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Opens the shared database per operation; definitions change only on explicit user action. */
export function createSqliteAgentStore(options: {
  readonly filename: string;
  readonly now?: () => Date;
}): AgentStore {
  const now = options.now ?? (() => new Date());

  function withDatabase<T>(operation: (database: DatabaseSync) => T): T {
    const database = openSharedDatabase(options.filename);
    try {
      database.exec(createTableSql);
      return operation(database);
    } finally {
      database.close();
    }
  }

  return {
    list() {
      return withDatabase((database) =>
        database
          .prepare('SELECT definition_json FROM custom_agents ORDER BY id')
          .all()
          .flatMap((row) => {
            const definition = readDefinition(row);
            return definition === undefined ? [] : [definition];
          }),
      );
    },
    get(id) {
      return withDatabase((database) => {
        const row = database
          .prepare('SELECT definition_json FROM custom_agents WHERE id = ?')
          .get(id);
        return row === undefined ? undefined : readDefinition(row);
      });
    },
    create(definition) {
      withDatabase((database) => {
        const result = database
          .prepare(
            'INSERT OR IGNORE INTO custom_agents (id, definition_json, updated_at) VALUES (?, ?, ?)',
          )
          .run(definition.id, JSON.stringify(definition), now().toISOString());
        if (result.changes === 0)
          throw new AgentStoreError('agent-exists', `Agent "${definition.id}" 已存在`);
      });
    },
    update(definition) {
      withDatabase((database) => {
        const result = database
          .prepare('UPDATE custom_agents SET definition_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(definition), now().toISOString(), definition.id);
        if (result.changes === 0)
          throw new AgentStoreError('agent-not-found', `Agent "${definition.id}" 不存在`);
      });
    },
    remove(id) {
      withDatabase((database) => {
        const result = database.prepare('DELETE FROM custom_agents WHERE id = ?').run(id);
        if (result.changes === 0)
          throw new AgentStoreError('agent-not-found', `Agent "${id}" 不存在`);
      });
    },
  };
}

/** In-memory store for tests and Servers started without a database file. */
export function createInMemoryAgentStore(): AgentStore {
  const definitions = new Map<string, AgentDefinition>();
  return {
    list: () => [...definitions.values()].sort((a, b) => a.id.localeCompare(b.id)),
    get: (id) => definitions.get(id),
    create(definition) {
      if (definitions.has(definition.id))
        throw new AgentStoreError('agent-exists', `Agent "${definition.id}" 已存在`);
      definitions.set(definition.id, definition);
    },
    update(definition) {
      if (!definitions.has(definition.id))
        throw new AgentStoreError('agent-not-found', `Agent "${definition.id}" 不存在`);
      definitions.set(definition.id, definition);
    },
    remove(id) {
      if (!definitions.delete(id))
        throw new AgentStoreError('agent-not-found', `Agent "${id}" 不存在`);
    },
  };
}
