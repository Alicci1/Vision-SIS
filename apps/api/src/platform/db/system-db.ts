import { sql } from 'kysely';
import type { Database, Tx } from './types';

/** Access to global tables only. No institution is set, so institution-owned tables show no rows here. */
export class SystemDb {
  constructor(private readonly db: Database) {}

  /** Opens a transaction with the institution and actor cleared, then runs fn inside it. */
  async run<T>(fn: (trx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      // Clear rather than trust: a session-level value left on a pooled connection must not reach global work.
      await sql`select set_config('app.institution_id', '', true), set_config('app.actor', '', true)`.execute(
        trx,
      );
      return fn(trx);
    });
  }
}
