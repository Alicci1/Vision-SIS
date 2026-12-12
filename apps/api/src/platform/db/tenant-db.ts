import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'kysely';
import type { Actor } from '../actor';
import { parseInstitutionId, type InstitutionId } from '../ids';
import {
  assertUsable,
  BROKEN,
  ENDED,
  newAmbientTransaction,
  type AmbientFrame,
  type AmbientTransaction,
} from './ambient-transaction';
import type { Database, RequestContext, Tx } from './types';

/**
 * The server's limits on an ambient transaction, both backstops above the runners' own two-minute run limit (so no
 * statement or wait inside a run that keeps its limit is cut) and below the job claim's five minutes. Idle: how long it
 * may sit waiting on Node before the server ends it. Statement: how long any one statement may run, so a run that
 * passed its limit while a long statement held its connection is rolled back once that statement is cut.
 */
const AMBIENT_LIMITS: ServerLimits = { idle: '150s', statement: '150s' };
const OVERLAP = 'Runs that share a transaction must not overlap';
const NESTED_STILL_OPEN = 'A run ended while a run inside it was still open';

/** Transaction-local limits the server enforces, as PostgreSQL intervals. */
interface ServerLimits {
  /** idle_in_transaction_session_timeout */
  readonly idle: string;
  /** statement_timeout */
  readonly statement: string;
}

/** The only way to read or write institution-owned tables: row security limits every query to one institution. */
export class TenantDb {
  /** The ambient transaction, if any, of the code runAsAmbient's fn calls. Per instance: a transaction is one pool's. */
  readonly #frames = new AsyncLocalStorage<AmbientFrame>();
  /** Every context runAsAmbient was given: such a context never opens a transaction of its own. */
  readonly #ambientContexts = new WeakSet<RequestContext>();

  constructor(private readonly db: Database) {}

  /**
   * Opens a transaction, sets the institution and actor for that transaction alone, then runs fn inside it. Inside
   * runAsAmbient, a run with the very context object runAsAmbient was given joins its transaction instead (see there).
   * A context that runAsAmbient was given is refused once its transaction has ended, and anywhere outside it.
   */
  async run<T>(ctx: RequestContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
    const frame = this.#frames.getStore();
    // By identity, not by value: only the object the runner made and handed to the handler joins.
    if (frame?.ambient.ctx === ctx) {
      if (!frame.ambient.open) {
        throw new Error(ENDED);
      }
      return this.join(frame, fn);
    }
    // Work a handler left running, after its transaction ended: committing it on its own would put a change outside
    // the delivery, and the retry would make it again.
    if (this.#ambientContexts.has(ctx)) {
      throw new Error(ENDED);
    }
    return this.open(ctx, fn);
  }

  /**
   * Opens a transaction like run, and makes it the ambient transaction of this ctx object while fn runs: every run with
   * the same object inside fn, at any depth of calls, joins it through a savepoint instead of opening its own. So the
   * changes a handler makes through ordinary services commit, or roll back, together with what fn writes itself. A
   * joined run that fails rolls back to its savepoint and rethrows, so a caller that catches the error can carry on.
   * Joined runs of one context must not overlap: a run may join only from inside the innermost open one. A joined run
   * that ends while a run inside it is still open, or whose rollback to its savepoint fails, breaks the transaction: no
   * later join is allowed and runAsAmbient rejects, so nothing of it commits. A run with any other context, even an
   * equal copy, opens its own transaction as usual. The context is ambient for good: from the moment fn has settled,
   * before COMMIT or ROLLBACK is sent, every run with it and every statement through a joined run's trx is refused. The
   * server ends the transaction if it sits idle, and cuts any one statement of it, past AMBIENT_LIMITS. For the event
   * dispatcher and the job runner only; requests never call it, so nothing is ambient, and no limit is set, while a
   * request is served.
   */
  async runAsAmbient<T>(ctx: RequestContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
    if (this.#ambientContexts.has(ctx)) {
      throw new Error('A context is made ambient only once');
    }
    this.#ambientContexts.add(ctx);
    return this.open(
      ctx,
      async (trx) => {
        const ambient = newAmbientTransaction(ctx, trx);
        try {
          const result = await this.#frames.run({ ambient, run: null }, () => fn(trx));
          if (ambient.broken) {
            // A joined run broke the transaction and fn carried on: rolling back is the only safe end.
            throw new Error(BROKEN);
          }
          return result;
        } finally {
          // Closing: from here on, nothing of the handler's reaches the connection before COMMIT or ROLLBACK.
          ambient.open = false;
        }
      },
      AMBIENT_LIMITS,
    );
  }

  /**
   * Runs fn in trx with lock waits limited to limitMs: a statement that waits longer for a lock fails with SQLSTATE
   * 55P03 (lock_not_available). The limit applies to fn alone; when fn fails, the transaction is rolled back anyway.
   */
  async withLockTimeout<T>(trx: Tx, limitMs: number, fn: () => Promise<T>): Promise<T> {
    const { rows } = await sql<{
      previous: string;
    }>`select current_setting('lock_timeout') as previous`.execute(trx);
    const previous = rows[0]?.previous ?? '0';
    await sql`select set_config('lock_timeout', ${`${String(limitMs)}ms`}, true)`.execute(trx);
    const result = await fn();
    await sql`select set_config('lock_timeout', ${previous}, true)`.execute(trx);
    return result;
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

  /** Opens a transaction for ctx, with the server limits when they are given, and runs fn inside it. */
  private async open<T>(
    ctx: RequestContext,
    fn: (trx: Tx) => Promise<T>,
    limits?: ServerLimits,
  ): Promise<T> {
    // The type alone is not enough: a context built from unchecked input must never reach the database.
    const institutionId = parseInstitutionId(ctx.institutionId);
    return this.db.transaction().execute(async (trx) => {
      // is_local = true ends every setting with the transaction, so a pooled connection never carries them on. One
      // statement for all of them.
      await (
        limits === undefined
          ? sql`select set_config('app.institution_id', ${institutionId}, true), set_config('app.actor', ${ctx.actor}, true)`
          : sql`select set_config('app.institution_id', ${institutionId}, true), set_config('app.actor', ${ctx.actor}, true),
            set_config('idle_in_transaction_session_timeout', ${limits.idle}, true),
            set_config('statement_timeout', ${limits.statement}, true)`
      ).execute(trx);
      return fn(trx);
    });
  }

  /**
   * Runs fn in the ambient transaction, inside a savepoint of its own, handing it the guarded trx. The settings need no
   * change: the transaction was opened for this very context.
   */
  private async join<T>(frame: AmbientFrame, fn: (trx: Tx) => Promise<T>): Promise<T> {
    const { ambient } = frame;
    // Checked and taken before the first await, so of two runs started together the second is refused, and so is work
    // left behind by a joined run that has ended. Overlapping savepoints would release or roll back each other's work.
    if (ambient.broken) {
      throw new Error(BROKEN);
    }
    if (ambient.innermost !== frame.run) {
      throw new Error(OVERLAP);
    }
    const outer = ambient.innermost;
    const run = {};
    ambient.innermost = run;
    ambient.depth += 1;
    // One open savepoint per depth, so the depth names it.
    const savepoint = sql.id(`ambient_run_${String(ambient.depth)}`);
    try {
      assertUsable(ambient);
      await sql`savepoint ${savepoint}`.execute(ambient.trx);
      let result: T;
      try {
        result = await this.#frames.run({ ambient, run }, () => fn(ambient.guarded));
      } catch (error: unknown) {
        this.breakIfNestedOpen(ambient, run);
        await this.rollBackTo(ambient, savepoint, error);
        throw error;
      }
      if (this.breakIfNestedOpen(ambient, run)) {
        throw new Error(NESTED_STILL_OPEN);
      }
      // Not once the transaction is closing or broken: nothing more of the run reaches the connection.
      assertUsable(ambient);
      await sql`release savepoint ${savepoint}`.execute(ambient.trx);
      return result;
    } finally {
      ambient.depth -= 1;
      ambient.innermost = outer;
    }
  }

  /**
   * Breaks the transaction when a run inside this one is still open as this one ends: that run's savepoint would share a
   * name with a later sibling's, and its rollback would undo the sibling's writes. True when it did.
   */
  private breakIfNestedOpen(ambient: AmbientTransaction, run: object): boolean {
    if (ambient.innermost === run) {
      return false;
    }
    ambient.broken = true;
    return true;
  }

  /**
   * Rolls back to the savepoint after a joined run failed, unless the transaction is closing or broken: then nothing of
   * it commits anyway, and nothing more reaches the connection. When the rollback fails, for any reason, the transaction
   * is broken, so nothing of it commits, and the run's own error is rethrown as the one worth reporting.
   */
  private async rollBackTo(
    ambient: AmbientTransaction,
    savepoint: ReturnType<typeof sql.id>,
    error: unknown,
  ): Promise<void> {
    if (!ambient.open || ambient.broken) {
      return;
    }
    try {
      await sql`rollback to savepoint ${savepoint}`.execute(ambient.trx);
    } catch {
      ambient.broken = true;
      throw error;
    }
  }
}
