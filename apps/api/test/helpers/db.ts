import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { applyMigrations } from '../../../../tools/migrate';

const POSTGRES_IMAGE = 'postgres:18-alpine';
const APP_ROLE = 'visionsis_app';
const APP_PASSWORD_BYTES = 24;

export interface MigratedDb {
  /** Superuser connection URL, for tooling and for tests that inspect the schema. It bypasses row security. */
  readonly adminUrl: string;
  stop(): Promise<void>;
}

export interface TestDb extends MigratedDb {
  /** Connection URL for role visionsis_app. */
  readonly url: string;
}

export interface QueryResult {
  readonly rows: Record<string, unknown>[];
}

/** Pool error handler for tests that expect none: rethrowing makes Vitest report the error and fail the run. */
export function failOnPoolError(error: Error): never {
  throw error;
}

/** Runs one statement, with optional bound parameters, on a fresh connection and returns its rows. */
export async function query(
  url: string,
  sql: string,
  params: readonly unknown[] = [],
): Promise<QueryResult> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const result = await client.query<Record<string, unknown>>(sql, [...params]);
    return { rows: result.rows };
  } finally {
    await client.end();
  }
}

/** Runs statements in one DO block as visionsis_migrator, the way a migration runs, through the superuser URL. */
export async function asMigrator(adminUrl: string, statements: string): Promise<void> {
  await query(adminUrl, `do $$ begin set local role visionsis_migrator; ${statements}; end $$`);
}

/** Starts PostgreSQL in a container and applies every migration as the superuser. */
export async function startMigratedDb(): Promise<MigratedDb> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const adminUrl = container.getConnectionUri();
  try {
    await applyMigrations(adminUrl);
  } catch (error: unknown) {
    await container.stop();
    throw error;
  }
  return {
    adminUrl,
    stop: async (): Promise<void> => {
      await container.stop();
    },
  };
}

/** Starts a migrated database and returns a URL for the app role, whose password is random per run. */
export async function startTestDb(): Promise<TestDb> {
  const migrated = await startMigratedDb();
  try {
    // Hex digits only, so interpolating into the statement is safe (ALTER ROLE takes no parameters).
    const password = randomBytes(APP_PASSWORD_BYTES).toString('hex');
    await query(migrated.adminUrl, `alter role ${APP_ROLE} password '${password}'`);
    const url = new URL(migrated.adminUrl);
    url.username = APP_ROLE;
    url.password = password;
    return {
      url: url.toString(),
      adminUrl: migrated.adminUrl,
      stop: async (): Promise<void> => {
        await migrated.stop();
      },
    };
  } catch (error: unknown) {
    await migrated.stop();
    throw error;
  }
}
