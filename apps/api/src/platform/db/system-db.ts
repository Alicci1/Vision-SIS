import { sql } from 'kysely';
import type { Actor } from '../actor';
import type { Database, Tx } from './types';

/** How a SystemDb run that writes is recorded. */
export interface SystemWrite {
  /** Who the global audit log records for every change the run makes. */
  readonly actor: Actor;
}

/**
 * Access to global tables only. No institution is set, so institution-owned tables show no rows here. Every change
 * to a global table is recorded in the global audit log, so a run that writes one names its actor.
 */
export class SystemDb {
  constructor(private readonly db: Database) {}

  /**
   * Opens a transaction with the institution cleared, sets the actor for that transaction alone, then runs fn inside
   * it. Without a write's actor the actor stays cleared: reads work, and the audit trigger refuses every change to a
   * global table with "audit actor missing".
   */
  async run<T>(fn: (trx: Tx) => Promise<T>, write?: SystemWrite): Promise<T> {
    // Empty is what clears the setting, for the trigger as for row security.
    const actor = write?.actor ?? '';
    return this.db.transaction().execute(async (trx) => {
      // Clear rather than trust: a session-level value left on a pooled connection must not reach global work.
      // is_local = true ends both settings with the transaction, so a pooled connection never carries them on.
      await sql`select set_config('app.institution_id', '', true), set_config('app.actor', ${actor}, true)`.execute(
        trx,
      );
      return fn(trx);
    });
  }
}
