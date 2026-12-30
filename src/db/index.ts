import { existsSync } from 'node:fs';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import { applyMigrations } from './migrations';
import * as schema from './schema';

export type PersistenceMode = 'uninitialized' | 'memory' | 'postgres' | 'degraded';

let dbInstance: ReturnType<typeof drizzle<typeof schema>> | null = null;
let sqlClient: ReturnType<typeof postgres> | null = null;
let isConnectedToPostgres = false;

/**
 * Why a process is not using PostgreSQL:
 * - `uninitialized`: no connection attempt has completed yet
 * - `memory`: intentional in-memory mode (development / explicit opt-in)
 * - `postgres`: connected
 * - `degraded`: a database was configured but the connection failed; retry allowed
 */
let persistenceMode: PersistenceMode = 'uninitialized';

/** Single-flight guard: concurrent callers share one connection attempt. */
let connecting: Promise<boolean> | null = null;

let lastFailureAt = 0;
let lastInitError: string | null = null;

const RETRY_COOLDOWN_MS = Math.max(0, Number(process.env.DB_RETRY_COOLDOWN_MS ?? 2_000));

export interface DbStatus {
  mode: PersistenceMode;
  connected: boolean;
  lastError: string | null;
}

/**
 * Server-side guards applied to every pooled connection. Without them a stuck
 * query or lock wait can pin a pool slot (and a transaction) forever.
 * Set a value to 0 to disable that individual timeout.
 */
function startupParameters(): Record<string, string | number> {
  const parameters: Record<string, string | number> = { application_name: 'sequent' };
  const statementTimeout = Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 30_000);
  const lockTimeout = Number(process.env.DB_LOCK_TIMEOUT_MS ?? 5_000);
  const idleInTransaction = Number(process.env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS ?? 60_000);

  if (Number.isFinite(statementTimeout) && statementTimeout > 0) {
    parameters.statement_timeout = statementTimeout;
  }
  if (Number.isFinite(lockTimeout) && lockTimeout > 0) {
    parameters.lock_timeout = lockTimeout;
  }
  if (Number.isFinite(idleInTransaction) && idleInTransaction > 0) {
    parameters.idle_in_transaction_session_timeout = idleInTransaction;
  }
  return parameters;
}

export function getDbStatus(): DbStatus {
  return {
    mode: persistenceMode,
    connected: isConnectedToPostgres,
    lastError: lastInitError,
  };
}

export async function getDb() {
  if (!isConnectedToPostgres) {
    // Intentional in-memory mode is the only mode allowed to use the in-memory
    // repository. A configured-but-unavailable database fails closed instead of
    // silently splitting persistence between RAM and PostgreSQL.
    if (persistenceMode === 'memory') return null;
    await initDb();
    if (persistenceMode === 'degraded') {
      throw new Error(
        `[Sequent DB] PostgreSQL is configured but unavailable${
          lastInitError ? `: ${lastInitError}` : ''
        }. Refusing to fall back to in-memory persistence.`
      );
    }
  }
  return dbInstance;
}

export function isDbConnected(): boolean {
  return isConnectedToPostgres;
}

/**
 * Live health probe for /api/health. Deliberately does NOT mutate the repository
 * routing flag: a transient probe failure must not silently switch a Postgres-backed
 * process to the in-memory fallback and split persistence.
 */
export async function pingDb(): Promise<boolean> {
  if (!sqlClient) return false;
  try {
    await sqlClient`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

async function connect(): Promise<boolean> {
  const isProd = process.env.NODE_ENV === 'production';
  const customUrl = process.env.DATABASE_URL;
  const forceMemory = process.env.SEQUENT_PERSISTENCE === 'memory';

  const defaultSocketDir = existsSync('/var/run/postgresql')
    ? '/var/run/postgresql'
    : existsSync('/tmp/.s.PGSQL.5432')
      ? '/tmp'
      : undefined;
  const host = process.env.POSTGRES_HOST || defaultSocketDir;
  const database = process.env.POSTGRES_DB || 'sequent_db';
  const username = process.env.POSTGRES_USER || 'sequent_user';
  const password = process.env.POSTGRES_PASSWORD;
  const port = Number(process.env.POSTGRES_PORT || 5432);

  // Explicit opt-in for tests/dev: never auto-discover a local socket. A full
  // DATABASE_URL still wins, so the PostgreSQL test suite can opt back in. The
  // flag is honoured regardless of NODE_ENV because it is an explicit choice.
  if (forceMemory && !customUrl) {
    persistenceMode = 'memory';
    lastInitError = null;
    console.log('[Sequent DB] SEQUENT_PERSISTENCE=memory; using in-memory persistence.');
    return false;
  }

  // If not in prod and no socket/url/host configured, stay in dev in-memory mode
  if (!customUrl && !host && !isProd) {
    persistenceMode = 'memory';
    lastInitError = null;
    console.log(
      '[Sequent DB] Running in local development mode (no PostgreSQL socket available). Persistence stored in memory.'
    );
    return false;
  }

  let client: ReturnType<typeof postgres> | null = null;
  try {
    const connection = startupParameters();
    if (customUrl) {
      client = postgres(customUrl, { connect_timeout: 3, max: 10, connection });
    } else {
      client = postgres({
        host: host || defaultSocketDir,
        port,
        database,
        username,
        password,
        connect_timeout: 3,
        max: 10,
        connection,
      });
    }

    // Ping check
    await client`SELECT 1`;

    // Apply ordered, idempotent Drizzle migrations (tables, indexes, constraints)
    await applyMigrations(client);

    sqlClient = client;
    dbInstance = drizzle(client, { schema });
    isConnectedToPostgres = true;
    persistenceMode = 'postgres';
    lastInitError = null;
    lastFailureAt = 0;

    console.log(
      `[Sequent DB] Connected to PostgreSQL (${host ? `socket/host: ${host}` : 'url'}), database "${database}".`
    );
    return true;
  } catch (err: any) {
    const message = err?.message || String(err);
    console.warn(
      `[Sequent DB] PostgreSQL unavailable (${message}). ${
        isProd
          ? 'Production refuses to fall back to in-memory persistence.'
          : 'Will retry; set SEQUENT_PERSISTENCE=memory to force in-memory mode.'
      }`
    );
    if (client) {
      try {
        await client.end({ timeout: 1 });
      } catch {
        // Best effort: the pool may already be unusable.
      }
    }
    isConnectedToPostgres = false;
    persistenceMode = 'degraded';
    lastInitError = message;
    lastFailureAt = Date.now();
    dbInstance = null;
    sqlClient = null;
    return false;
  }
}

/**
 * Connect (or return the existing connection). A failed attempt is NOT latched:
 * the next call reconnects, subject to a short cooldown so request handlers
 * cannot hammer an unavailable database. `force` bypasses the cooldown for the
 * startup retry loop.
 */
export async function initDb(force = false): Promise<boolean> {
  if (isConnectedToPostgres) return true;
  if (persistenceMode === 'memory') return false;
  if (connecting) return connecting;
  if (!force && persistenceMode === 'degraded' && Date.now() - lastFailureAt < RETRY_COOLDOWN_MS) {
    return false;
  }

  connecting = connect().finally(() => {
    connecting = null;
  });
  return connecting;
}

export async function closeDb(): Promise<void> {
  if (connecting) {
    try {
      await connecting;
    } catch {
      // The attempt already logged its failure.
    }
  }
  if (sqlClient) {
    await sqlClient.end();
    sqlClient = null;
  }
  dbInstance = null;
  isConnectedToPostgres = false;
  persistenceMode = 'uninitialized';
  lastFailureAt = 0;
  lastInitError = null;
}
