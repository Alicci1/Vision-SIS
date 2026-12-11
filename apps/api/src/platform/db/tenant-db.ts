import { sql } from 'kysely';
import type { Actor } from '../actor';
import { parseInstitutionId, type InstitutionId } from '../ids';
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

  /**
   * Creates an institution and its first rows in one transaction, recorded under the actor: create inserts the
   * institution (a global row) with no institution set, then the transaction is set to the new institution and fn writes
   * its rows. Either everything is written or nothing is. For the operator command that creates a school.
   */
  async runNewInstitution<T>(
    actor: Actor,
    create: (trx: Tx) => Promise<InstitutionId>,
    fn: (trx: Tx, institutionId: InstitutionId) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      // is_local = true ends both settings with the transaction, so a pooled connection never carries them on.
      await sql`select set_config('app.institution_id', '', true), set_config('app.actor', ${actor}, true)`.execute(
        trx,
      );
      const institutionId = parseInstitutionId(await create(trx));
      await sql`select set_config('app.institution_id', ${institutionId}, true)`.execute(trx);
      return fn(trx, institutionId);
    });
  }
}
