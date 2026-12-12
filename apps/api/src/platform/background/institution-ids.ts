import type { SystemDb } from '../db/system-db';
import { parseInstitutionId, type InstitutionId } from '../ids';

/**
 * Every institution's id, in a global read that writes nothing. Row security shows a school's events and jobs only
 * inside that school's own transaction, so the dispatcher and the job runner visit the schools one by one.
 */
export async function allInstitutionIds(systemDb: SystemDb): Promise<InstitutionId[]> {
  const rows = await systemDb.run((trx) =>
    trx.selectFrom('platform.institution').select('id').orderBy('id').execute(),
  );
  return rows.map((row) => parseInstitutionId(row.id));
}
