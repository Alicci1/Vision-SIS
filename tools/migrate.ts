import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { readMigratorConfig } from '../apps/api/src/config/config';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(TOOLS_DIR, '../apps/api/db/migrations');

const ROLE_BOOTSTRAP_MIGRATION = '0001_roles.sql';
const MIGRATOR_ROLE = 'visionsis_migrator';

async function listMigrationNames(dir: string): Promise<string[]> {
  const names = await readdir(dir);
  return names.filter((name) => name.endsWith('.sql')).sort();
}

async function listAppliedNames(client: Client): Promise<Set<string>> {
  const table = await client.query<{ present: boolean }>(
    "select to_regclass('platform.schema_migration') is not null as present",
  );
  if (table.rows[0]?.present !== true) {
    return new Set();
  }
  const applied = await client.query<{ name: string }>(
    'select name from platform.schema_migration',
  );
  return new Set(applied.rows.map((row) => row.name));
}

async function applyOne(client: Client, dir: string, name: string): Promise<void> {
  const sql = await readFile(path.join(dir, name), 'utf8');
  await client.query('begin');
  try {
    // The role bootstrap creates the roles, so it is the one file that runs as the connecting superuser.
    if (name !== ROLE_BOOTSTRAP_MIGRATION) {
      await client.query(`set local role ${MIGRATOR_ROLE}`);
    }
    await client.query(sql);
    await client.query('insert into platform.schema_migration (name) values ($1)', [name]);
    await client.query('commit');
  } catch (error: unknown) {
    await client.query('rollback');
    throw error;
  }
}

/** Applies every migration not yet recorded, in filename order, one transaction each. Returns the names applied. */
export async function applyMigrations(
  url: string,
  dir: string = MIGRATIONS_DIR,
): Promise<string[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await listAppliedNames(client);
    const pending = (await listMigrationNames(dir)).filter((name) => !applied.has(name));
    for (const name of pending) {
      await applyOne(client, dir, name);
    }
    return pending;
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const { DATABASE_URL_MIGRATOR } = readMigratorConfig();
  const applied = await applyMigrations(DATABASE_URL_MIGRATOR);
  process.stdout.write(
    applied.length === 0 ? 'No pending migrations.\n' : `Applied: ${applied.join(', ')}\n`,
  );
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
