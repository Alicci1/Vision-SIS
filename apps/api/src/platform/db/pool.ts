import { Kysely, PostgresDialect } from 'kysely';
import { Pool, type PoolClient } from 'pg';
import type { DB } from './generated/db';
import type { Database } from './types';

/** How long a query waits for a pooled connection by default before it fails. */
export const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

export interface DatabaseOptions {
  /** Connection URL. The API connects as visionsis_app, never as an owner or a superuser. */
  readonly url: string;
  /** Most connections the pool opens. The pg default applies when absent. */
  readonly maxConnections?: number;
  /**
   * How long, in milliseconds, a query waits for a free pooled connection or for a new one to connect before it fails
   * with "timeout exceeded when trying to connect". DEFAULT_CONNECTION_TIMEOUT_MS when absent. Without a limit, an
   * exhausted pool makes every later query wait for ever and the API stops answering without a word.
   */
  readonly connectionTimeoutMillis?: number;
  /**
   * A role every connection takes as soon as it opens, as SET ROLE would. Only the operator command line sets it: it
   * connects with the migrator URL, as migrations do, and works as the table owner, visionsis_migrator, never as the
   * superuser in the URL.
   */
  readonly role?: string;
  /**
   * Receives the first error of each pooled connection that fails, whether it is idle or checked out,
   * for example when the server ends it. Later errors from the same dead connection are not passed on.
   * Required: an unheard connection error is thrown and ends the process.
   * A failed connection is never reused: the pool drops it at once if idle, or when it is released.
   */
  readonly onPoolError: (error: Error) => void;
}

/** Opens a connection pool with the typed query builder over it. Call destroy() on the result to close it. */
export function createDatabase(options: DatabaseOptions): Database {
  const pool = new Pool({
    connectionString: options.url,
    max: options.maxConnections,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    // Sent with the connection's start-up message, so no query runs before the role is taken.
    ...(options.role === undefined ? {} : { options: `-c role=${options.role}` }),
  });
  // A dying connection emits more than one error (the server's message, then the closed socket),
  // and the pool re-emits an idle connection's first error: report each connection once.
  const failedClients = new WeakSet<PoolClient>();
  const reportOnce = (error: Error, client: PoolClient): void => {
    if (failedClients.has(client)) {
      return;
    }
    failedClients.add(client);
    options.onPoolError(error);
  };
  // pg-pool removes its own error listener while a connection is checked out, and Kysely adds none,
  // so every connection gets a listener that lasts its whole life.
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      reportOnce(error, client);
    });
  });
  // pg-pool re-emits idle connection errors on the pool, and throws if nothing listens there.
  pool.on('error', reportOnce);
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
