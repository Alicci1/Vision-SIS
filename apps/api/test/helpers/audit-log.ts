import { z } from 'zod';
import { query } from './db';

/** The two audit logs: one for institution-owned tables, one for global tables. */
export const TENANT_LOG = 'audit.change_log';
export const GLOBAL_LOG = 'audit.global_change_log';
export type AuditLog = typeof TENANT_LOG | typeof GLOBAL_LOG;

const snapshotSchema = z.record(z.string(), z.unknown()).nullable();
const loggedChangeSchema = z.object({
  action: z.enum(['insert', 'update']),
  actor: z.string(),
  old_row: snapshotSchema,
  new_row: snapshotSchema,
  secret_columns_changed: z.array(z.string()),
  /** The whole entry as stored, to search for values that must not be in it. */
  stored: z.string(),
});

/** One entry of an audit log, read as the superuser. */
export type LoggedChange = z.infer<typeof loggedChangeSchema>;

/**
 * Every entry for one row in the given log, oldest first. Read through the superuser connection: the app role cannot
 * read the global log at all.
 */
export async function loggedChanges(
  adminUrl: string,
  log: AuditLog,
  table: string,
  rowId: string,
): Promise<LoggedChange[]> {
  // The log's name is one of two constants, so building the statement with it is safe.
  const { rows } = await query(
    adminUrl,
    `select action, actor, old_row, new_row, secret_columns_changed, to_jsonb(e)::text as stored
     from ${log} e where table_name = $1 and row_id = $2 order by seq`,
    [table, rowId],
  );
  return z.array(loggedChangeSchema).parse(rows);
}

/**
 * Every entry of the log as stored, every table's, as one text, to search for a value that must be nowhere in it. Read
 * through the superuser connection, which row security does not filter.
 */
export async function wholeLogText(adminUrl: string, log: AuditLog): Promise<string> {
  const { rows } = await query(
    adminUrl,
    `select coalesce(string_agg(to_jsonb(e)::text, E'\\n' order by seq), '') as text from ${log} e`,
  );
  return z.object({ text: z.string() }).parse(rows[0]).text;
}

/** How many entries the log holds for each of the given tables, in the order given. */
export async function countLogged(
  adminUrl: string,
  log: AuditLog,
  tables: readonly string[],
): Promise<number[]> {
  const counts: number[] = [];
  for (const table of tables) {
    const { rows } = await query(
      adminUrl,
      `select count(*)::int as n from ${log} where table_name = $1`,
      [table],
    );
    counts.push(z.object({ n: z.number() }).parse(rows[0]).n);
  }
  return counts;
}

/** Every column name the entry's old and new rows hold. */
export function loggedColumns(change: LoggedChange): string[] {
  return [...Object.keys(change.old_row ?? {}), ...Object.keys(change.new_row ?? {})];
}
