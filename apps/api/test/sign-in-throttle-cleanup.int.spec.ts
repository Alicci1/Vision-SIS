// Clearing stale sign-in counters. The worker calls app_api.delete_stale_sign_in_throttle() every hour, through SystemDb
// as system:sign-in-throttle-cleanup. The function deletes a row only when it holds no failure from the last 15 minutes
// and no lock that is still on, by the database's clock: it takes no time from the app. The app role deletes from no
// table itself (the table rules); the function, run as its owner, is its only way to remove a counter. A sign-in takes
// its counter row in one statement, so a cleanup that deletes the row meanwhile never makes the sign-in fail.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { normaliseEmail } from '../src/platform/auth/email-key';
import { deleteStaleSignInThrottle } from '../src/platform/auth/sign-in-throttle-cleanup';
import { SignInThrottleService } from '../src/platform/auth/sign-in-throttle.service';
import { SystemClock } from '../src/platform/clock/clock';
import { createWorker } from '../src/worker';
import { WORKER_TICK_MS } from '../src/worker-loop';
import { CollectingLogger, testConfig } from './helpers/app';
import { startBackgroundFixture, type BackgroundFixture } from './helpers/background';
import { asMigrator, query } from './helpers/db';

const WAIT_LIMIT_MS = 5_000;
const POLL_MS = 50;
// Sign-ins racing a cleanup that runs over and over: enough that the old two-statement take of the row failed.
const RACING_EMAILS = 4;
const ATTEMPTS_PER_EMAIL = 100;

/**
 * Each kind of row the cleanup sees, with times relative to the database's clock. Its email hash repeats one byte, so
 * the test can tell the rows apart.
 */
const ROWS = [
  {
    kind: 'old failure',
    byte: '01',
    failures: ["now() - interval '20 minutes'"],
    lockedUntil: 'null',
  },
  { kind: 'no failure', byte: '02', failures: [], lockedUntil: 'null' },
  {
    kind: 'lock ended',
    byte: '03',
    failures: ["now() - interval '40 minutes'"],
    lockedUntil: "now() - interval '1 minute'",
  },
  {
    kind: 'recent failure',
    byte: '04',
    failures: ["now() - interval '5 minutes'", "now() - interval '20 minutes'"],
    lockedUntil: 'null',
  },
  {
    kind: 'active lock',
    byte: '05',
    failures: ["now() - interval '20 minutes'"],
    lockedUntil: "now() + interval '10 minutes'",
  },
  // Either side of the 15-minute window.
  {
    kind: 'failure 14 minutes ago',
    byte: '06',
    failures: ["now() - interval '14 minutes'"],
    lockedUntil: 'null',
  },
  {
    kind: 'failure 16 minutes ago',
    byte: '07',
    failures: ["now() - interval '16 minutes'"],
    lockedUntil: 'null',
  },
] as const;
type RowKind = (typeof ROWS)[number]['kind'];
// The email hash of the first row (an old failure), so a test can write that row again.
const HASH_OF_OLD_FAILURE = `decode(repeat('${ROWS[0].byte}', 32), 'hex')`;
const KEPT: readonly RowKind[] = ['recent failure', 'active lock', 'failure 14 minutes ago'];

const bytesSchema = z.array(z.object({ byte: z.string() }));
const tablesSchema = z.array(z.object({ name: z.string() }));
const allowedSchema = z.object({ allowed: z.boolean() });

describe('sign-in throttle cleanup', () => {
  let fx: BackgroundFixture;

  /** The kinds of row still in the table, read as the superuser. */
  async function remaining(): Promise<RowKind[]> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select encode(substring(email_hash from 1 for 1), 'hex') as byte from platform.sign_in_throttle`,
    );
    const bytes = bytesSchema.parse(rows).map((row) => row.byte);
    return ROWS.filter((row) => bytes.includes(row.byte)).map((row) => row.kind);
  }

  beforeAll(async () => {
    fx = await startBackgroundFixture();
  });

  // Every row is written afresh as the table owner, its times aged against the database's clock.
  beforeEach(async () => {
    const values = ROWS.map(
      (row) =>
        `(decode(repeat('${row.byte}', 32), 'hex'), array[${row.failures.join(', ')}]::timestamptz[], ${row.lockedUntil})`,
    );
    await asMigrator(
      fx.testDb.adminUrl,
      `delete from platform.sign_in_throttle;
       insert into platform.sign_in_throttle (email_hash, recent_failures, locked_until) values ${values.join(', ')}`,
    );
  });

  afterAll(async () => {
    await fx.close();
  });

  it('deletes a row only when it holds no failure from the last 15 minutes and no lock still on', async () => {
    expect(await deleteStaleSignInThrottle(fx.systemDb)).toBe(ROWS.length - KEPT.length);
    expect(await remaining()).toEqual(KEPT);
  });

  it('lets the app role run the cleanup function, and delete from no table itself', async () => {
    const execute = await query(
      fx.testDb.adminUrl,
      `select has_function_privilege('visionsis_app', 'app_api.delete_stale_sign_in_throttle()', 'EXECUTE') as allowed`,
    );
    expect(allowedSchema.parse(execute.rows[0]).allowed).toBe(true);
    const deletable = await query(
      fx.testDb.adminUrl,
      `select format('%I.%I', n.nspname, c.relname) as name
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
         and has_table_privilege('visionsis_app', c.oid, 'DELETE')`,
    );
    expect(tablesSchema.parse(deletable.rows)).toEqual([]);
    await expect(query(fx.testDb.url, 'delete from platform.sign_in_throttle')).rejects.toThrow(
      /permission denied/,
    );
    expect(await remaining()).toHaveLength(ROWS.length);
  });

  it('never fails a sign-in when the cleanup deletes its counter row meanwhile', async () => {
    const throttle = new SignInThrottleService(fx.systemDb, new SystemClock());
    const failures: string[] = [];
    const racing = { on: true };
    const cleaner = (async (): Promise<number> => {
      let runs = 0;
      while (racing.on) {
        await deleteStaleSignInThrottle(fx.systemDb);
        runs += 1;
      }
      return runs;
    })();
    await Promise.all(
      Array.from({ length: RACING_EMAILS }, async (_unused, n) => {
        const email = normaliseEmail(`racing-${String(n)}@example.test`);
        for (let i = 0; i < ATTEMPTS_PER_EMAIL; i += 1) {
          try {
            await throttle.attempt(email, async () => {
              await Promise.resolve();
              return { outcome: 'succeeded' as const };
            });
          } catch (error: unknown) {
            failures.push(error instanceof Error ? error.constructor.name : 'unknown');
          }
        }
      }),
    );
    racing.on = false;
    expect(await cleaner).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });

  it('is run by the worker when it starts, then not again within the hour', async () => {
    const worker = await createWorker(testConfig(fx.testDb), { logger: new CollectingLogger() });
    const stop = new AbortController();
    let afterFirstRun: RowKind[] | undefined;
    try {
      const running = worker.run(stop.signal);
      for (
        let waited = 0;
        (await remaining()).length > KEPT.length && waited < WAIT_LIMIT_MS;
        waited += POLL_MS
      ) {
        await sleep(POLL_MS);
      }
      afterFirstRun = await remaining();
      // A stale row written now stays through the next ticks: the cleanup's hour has not passed.
      await asMigrator(
        fx.testDb.adminUrl,
        `insert into platform.sign_in_throttle (email_hash) values (${HASH_OF_OLD_FAILURE})`,
      );
      await sleep(2 * WORKER_TICK_MS + POLL_MS);
      stop.abort();
      await running;
    } finally {
      await worker.close();
    }
    expect(afterFirstRun).toEqual(KEPT);
    expect(await remaining()).toEqual([
      'old failure',
      'recent failure',
      'active lock',
      'failure 14 minutes ago',
    ]);
  });
});
