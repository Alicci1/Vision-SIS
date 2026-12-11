import {
  EXIT_CODES,
  type CommandContext,
  type CommandOutput,
  type ExitCode,
} from './command-context';

/** How many entries operator:global-audit prints unless asked. */
export const DEFAULT_AUDIT_LIMIT = 100;
/** The most entries one run prints. */
export const MAX_AUDIT_LIMIT = 1000;

/** Which entries to print: the newest limit of them, at or after since when it is given. */
export interface GlobalAuditQuery {
  readonly since: Date | null;
  readonly limit: number;
}

/**
 * pnpm api operator:global-audit. Prints the newest entries of the global audit log, at or after --since, oldest first,
 * one JSON object per line, and one note on standard error when the limit left older entries out. Read through the
 * table owner's connection: the app role can neither read nor write the log. A secret column is in the log only by
 * name, in secretColumnsChanged, so no secret value can be printed.
 */
export async function printGlobalAudit(
  context: CommandContext,
  query: GlobalAuditQuery,
  output: CommandOutput,
): Promise<ExitCode> {
  // One more than the limit, to tell whether any were left out.
  const found = await context.systemDb.run((trx) => {
    const newest = trx
      .selectFrom('audit.global_change_log')
      .select([
        'seq',
        'at',
        'table_name',
        'row_id',
        'action',
        'actor',
        'old_row',
        'new_row',
        'secret_columns_changed',
      ])
      .orderBy('seq', 'desc')
      .limit(query.limit + 1);
    return (query.since === null ? newest : newest.where('at', '>=', query.since)).execute();
  });
  const rows = found.slice(0, query.limit);
  for (const row of rows.reverse()) {
    output.line(
      JSON.stringify({
        seq: row.seq,
        at: row.at.toISOString(),
        table: row.table_name,
        rowId: row.row_id,
        action: row.action,
        actor: row.actor,
        oldRow: row.old_row,
        newRow: row.new_row,
        secretColumnsChanged: row.secret_columns_changed,
      }),
    );
  }
  if (found.length > query.limit) {
    output.error(
      `Printed only the newest ${String(query.limit)} entries: older ones were left out. Narrow with --since, or raise --limit (at most ${String(MAX_AUDIT_LIMIT)}).`,
    );
  }
  return EXIT_CODES.ok;
}
