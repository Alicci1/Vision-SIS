import { z } from 'zod';
import type { DB } from '../db/generated/db';
import type { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';

/** The changes the audit trigger records. Archiving is an update. */
export const AUDIT_ACTIONS = ['insert', 'update'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

type TableWithInstitution = {
  [Table in keyof DB]: DB[Table] extends { institution_id: unknown } ? Table : never;
}[keyof DB];

/** A schema-qualified table the audit trigger watches: every institution-owned table except the log itself. */
export type AuditedTable = Exclude<TableWithInstitution, 'audit.change_log'>;

const rowIdSchema = z.uuid();
const rowSnapshotSchema = z.record(z.string(), z.unknown()).nullable();

const auditEntrySchema = z.object({
  id: z.string(),
  table_name: z.string(),
  row_id: z.string(),
  action: z.enum(AUDIT_ACTIONS),
  actor: z.string(),
  at: z.date(),
  old_row: rowSnapshotSchema,
  new_row: rowSnapshotSchema,
});

/** One recorded change: who made it, when, and the row before and after. old_row is null for an insert. */
export type AuditEntry = z.infer<typeof auditEntrySchema>;

/** Reads the audit trail that the database trigger writes. */
export class AuditService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** Every recorded change to one row, oldest first. Only the caller's institution's entries are visible. */
  async history(
    ctx: RequestContext,
    tableName: AuditedTable,
    rowId: string,
  ): Promise<AuditEntry[]> {
    // Checked here so a malformed id fails clearly, without the value reaching a database error message.
    if (!rowIdSchema.safeParse(rowId).success) {
      throw new Error('Invalid row id: expected a UUID');
    }
    const rows = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('audit.change_log')
        .select(['id', 'table_name', 'row_id', 'action', 'actor', 'at', 'old_row', 'new_row'])
        .where('institution_id', '=', ctx.institutionId)
        .where('table_name', '=', tableName)
        .where('row_id', '=', rowId)
        .orderBy('seq')
        .execute(),
    );
    return rows.map((row) => auditEntrySchema.parse(row));
  }
}
