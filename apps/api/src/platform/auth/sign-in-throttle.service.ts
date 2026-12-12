import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { Clock } from '../clock/clock';
import { SystemDb, type SystemWrite } from '../db/system-db';
import type { Tx } from '../db/types';
import type { EmailKey } from './email-key';
import { FifoGate } from './fifo-gate';

const MINUTE_MS = 60_000;
/** Failures within any FAILURE_WINDOW_MS that lock the email. */
const FAILURES_BEFORE_LOCK = 5;
const FAILURE_WINDOW_MS = 15 * MINUTE_MS;
const LOCK_MS = 15 * MINUTE_MS;
/**
 * Attempts that may hold a throttle transaction at once in this process; the others wait in memory, before taking a
 * connection. A password attempt holds its pooled connection for its whole argon2 check, and the pool has pg's default
 * of 10 connections (createDatabase sets no maximum): without a limit, ten sign-ins in flight would take the whole pool,
 * and every other request would wait for it, then fail. Four is the number of argon2's worker threads (libuv's default
 * thread pool), so no more checks could run at once anyway and sign-in loses no speed, and six connections stay free
 * for everything else.
 */
const ATTEMPTS_AT_ONCE = 4;

/** How an attempt ends for the throttle: a failure is counted, a success clears the failures, uncounted leaves them. */
export const ATTEMPT_OUTCOMES = ['failed', 'succeeded', 'uncounted'] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** What checking an attempt found, with how it ends for the throttle. */
export interface CheckedAttempt {
  readonly outcome: AttemptOutcome;
}

// Columns of the stored row, qualified with the table's name: inside ON CONFLICT an unqualified column could also
// mean the row proposed for insertion (excluded).
function notLockedAt(now: Date): RawBuilder<boolean> {
  return sql<boolean>`(sign_in_throttle.locked_until is null or sign_in_throttle.locked_until <= ${now})`;
}

/** What the table keys a row on: the SHA-256 of the normalised email, so it holds no email address. */
function emailHashOf(emailKey: EmailKey): Buffer {
  return createHash('sha256').update(emailKey).digest();
}

/**
 * Locks a submitted email for 15 minutes after five failed sign-ins with it within any 15 minutes. Keyed on the
 * email, not the account, so an email with no account is counted and locked exactly like a real one, and stored
 * only as a hash.
 *
 * Attempts with one email run one at a time (see attempt): each reads the lock, is checked and is counted before the
 * next one reads the lock, so attempts sent at the same moment get no more checks than the lock allows. They queue on
 * the email's own row, taken for update, rather than on an advisory lock: the lock then lives with the count it guards,
 * in a table every attempt writes anyway, and shares no key space with any other lock. Across emails, at most
 * ATTEMPTS_AT_ONCE attempts hold a transaction at once.
 */
@Injectable()
export class SignInThrottleService {
  private readonly gate = new FifoGate(ATTEMPTS_AT_ONCE);

  constructor(
    private readonly systemDb: SystemDb,
    private readonly clock: Clock,
  ) {}

  /**
   * Runs one attempt with the email, one at a time with every other attempt with it. In one global transaction: takes
   * the email's row for update, adding it first if there is none, so that any other attempt with the email waits here;
   * while the email is locked, returns null without running check; otherwise runs check inside the transaction and,
   * before the row is let go, counts a failure or clears the failures as its outcome says. A write's actor is needed
   * when check changes a global table that is audited. Waits first, with no connection, for a place in the gate.
   */
  async attempt<T extends CheckedAttempt>(
    emailKey: EmailKey,
    check: (trx: Tx) => Promise<T>,
    write?: SystemWrite,
  ): Promise<T | null> {
    return this.gate.run(() => this.attemptInTransaction(emailHashOf(emailKey), check, write));
  }

  private async attemptInTransaction<T extends CheckedAttempt>(
    emailHash: Buffer,
    check: (trx: Tx) => Promise<T>,
    write: SystemWrite | undefined,
  ): Promise<T | null> {
    return this.systemDb.run(async (trx) => {
      const lockedUntil = await this.takeRow(trx, emailHash);
      // Read once the row is taken: an attempt that waited for it is judged and counted at the time it runs.
      const now = this.clock.now();
      if (lockedUntil !== null && lockedUntil > now) {
        return null;
      }
      const checked = await check(trx);
      switch (checked.outcome) {
        case 'failed':
          await this.countFailure(trx, emailHash, now);
          break;
        case 'succeeded':
          await this.clearFailures(trx, emailHash, now);
          break;
        case 'uncounted':
          break;
        default: {
          const unknown: never = checked.outcome;
          throw new Error(`Unknown attempt outcome: ${String(unknown)}`);
        }
      }
      return checked;
    }, write);
  }

  /** True while the email is locked. */
  async isLocked(emailKey: EmailKey): Promise<boolean> {
    const now = this.clock.now();
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.sign_in_throttle')
        .select('id')
        .where('email_hash', '=', emailHashOf(emailKey))
        .where('locked_until', '>', now)
        .executeTakeFirst(),
    );
    return row !== undefined;
  }

  /**
   * Clears the failures after a successful sign-in, unless the email is locked: a lock set by attempts made at the
   * same moment wins. True when the sign-in may go ahead.
   */
  async recordSuccess(emailKey: EmailKey): Promise<boolean> {
    const now = this.clock.now();
    return this.systemDb.run((trx) => this.clearFailures(trx, emailHashOf(emailKey), now));
  }

  /**
   * Takes the email's row for update, adding an empty one if there is none, and gives its lock's end. One statement:
   * the worker's cleanup may delete a stale row at any moment, and an insert-then-select could find the row gone between
   * the two. On a conflict the update changes nothing, but takes the row's lock and returns it as stored.
   */
  private async takeRow(trx: Tx, emailHash: Buffer): Promise<Date | null> {
    const row = await trx
      .insertInto('platform.sign_in_throttle')
      .values({ email_hash: emailHash, recent_failures: [], locked_until: null })
      .onConflict((conflict) =>
        conflict
          .column('email_hash')
          .doUpdateSet((eb) => ({ email_hash: eb.ref('excluded.email_hash') })),
      )
      .returning('locked_until')
      .executeTakeFirstOrThrow();
    return row.locked_until;
  }

  /**
   * Counts a failed sign-in. The row keeps the times of the failures within the last FAILURE_WINDOW_MS, at most
   * FAILURES_BEFORE_LOCK of them, and the one that makes FAILURES_BEFORE_LOCK locks the email for LOCK_MS. A locked
   * email is left as it is: its attempts are refused without being counted.
   */
  private async countFailure(trx: Tx, emailHash: Buffer, now: Date): Promise<void> {
    const windowStart = new Date(now.getTime() - FAILURE_WINDOW_MS);
    const lockedUntil = new Date(now.getTime() + LOCK_MS);
    // This failure and the stored ones still inside the window, newest first. Older ones are dropped, so the window
    // trails each attempt rather than starting at some earlier failure.
    const recentFailures = sql<Date[]>`array(
      select failed_at
      from unnest(array_prepend(${now}::timestamptz, sign_in_throttle.recent_failures)) as recent (failed_at)
      where failed_at > ${windowStart}
      order by failed_at desc
      limit ${FAILURES_BEFORE_LOCK}
    )`;
    await trx
      .insertInto('platform.sign_in_throttle')
      // The email's first counted failure: one of FAILURES_BEFORE_LOCK, so no lock yet.
      .values({ email_hash: emailHash, recent_failures: [now], locked_until: null })
      .onConflict((conflict) =>
        conflict
          .column('email_hash')
          .doUpdateSet({
            recent_failures: recentFailures,
            locked_until: sql<Date | null>`case when cardinality(${recentFailures}) >= ${FAILURES_BEFORE_LOCK} then ${lockedUntil}::timestamptz end`,
          })
          .where(notLockedAt(now)),
      )
      .execute();
  }

  /** Clears the failures unless the email is locked. True when they were cleared. */
  private async clearFailures(trx: Tx, emailHash: Buffer, now: Date): Promise<boolean> {
    const cleared = { recent_failures: [], locked_until: null };
    const row = await trx
      .insertInto('platform.sign_in_throttle')
      .values({ email_hash: emailHash, ...cleared })
      .onConflict((conflict) =>
        conflict.column('email_hash').doUpdateSet(cleared).where(notLockedAt(now)),
      )
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }
}
