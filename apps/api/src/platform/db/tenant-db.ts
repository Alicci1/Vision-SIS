import { sql } from 'kysely';
import { parseInstitutionId } from '../ids';
import type { Database, RequestContext, Tx } from './types';

/** The only way to read or write institution-owned tables: row security limits every query to one institution. */
export class TenantDb {
  constructor(private readonly db: Database) {}

  /** Opens a transaction, sets the institution and actor for that transaction alone, then runs fn inside it. */
  async run<T>(ctx: RequestContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
    // The type alone is not enough: a context built from unchecked input must never reach the database.
    const institutionId = parseInstitutionId(ctx.institutionId);
    return this.db.transaction().execute(async (trx) => {
      // is_local = true ends both settings with the transaction, so a pooled connection never carries them on.
      await sql`select set_config('app.institution_id', ${institutionId}, true), set_config('app.actor', ${ctx.actor}, true)`.execute(
        trx,
      );
      return fn(trx);
    });
  }
}
