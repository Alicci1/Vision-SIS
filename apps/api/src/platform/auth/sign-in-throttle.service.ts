import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { Clock } from '../clock/clock';
import { SystemDb } from '../db/system-db';
import type { EmailKey } from './email-key';

const MINUTE_MS = 60_000;
/** Failures within any FAILURE_WINDOW_MS that lock the email. */
const FAILURES_BEFORE_LOCK = 5;
const FAILURE_WINDOW_MS = 15 * MINUTE_MS;
const LOCK_MS = 15 * MINUTE_MS;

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
 * only as a hash. Each change is one insert ... on conflict statement, so attempts made at the same moment are all
 * counted and a lock cannot be overtaken.
 */
@Injectable()
export class SignInThrottleService {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly clock: Clock,
  ) {}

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
   * Counts a failed sign-in. The row keeps the times of the failures within the last FAILURE_WINDOW_MS, at most
   * FAILURES_BEFORE_LOCK of them, and the one that makes FAILURES_BEFORE_LOCK locks the email for LOCK_MS. A locked
   * email is left as it is: its attempts are refused without being counted.
   */
  async recordFailure(emailKey: EmailKey): Promise<void> {
    const now = this.clock.now();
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
    await this.systemDb.run((trx) =>
      trx
        .insertInto('platform.sign_in_throttle')
        // The email's first counted failure: one of FAILURES_BEFORE_LOCK, so no lock yet.
        .values({ email_hash: emailHashOf(emailKey), recent_failures: [now], locked_until: null })
        .onConflict((conflict) =>
          conflict
            .column('email_hash')
            .doUpdateSet({
              recent_failures: recentFailures,
              locked_until: sql<Date | null>`case when cardinality(${recentFailures}) >= ${FAILURES_BEFORE_LOCK} then ${lockedUntil}::timestamptz end`,
            })
            .where(notLockedAt(now)),
        )
        .execute(),
    );
  }

  /**
   * Clears the failures after a successful sign-in, unless the email is locked: a lock set by attempts made at the
   * same moment wins. True when the sign-in may go ahead.
   */
  async recordSuccess(emailKey: EmailKey): Promise<boolean> {
    const now = this.clock.now();
    const cleared = { recent_failures: [], locked_until: null };
    const row = await this.systemDb.run((trx) =>
      trx
        .insertInto('platform.sign_in_throttle')
        .values({ email_hash: emailHashOf(emailKey), ...cleared })
        .onConflict((conflict) =>
          conflict.column('email_hash').doUpdateSet(cleared).where(notLockedAt(now)),
        )
        .returning('id')
        .executeTakeFirst(),
    );
    return row !== undefined;
  }
}
