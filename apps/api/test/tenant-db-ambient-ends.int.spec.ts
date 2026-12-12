// When an ambient transaction ends. A context that is or was ambient never opens a transaction of its own: once its
// transaction has ended, every run with it is refused, and so is every statement of a joined run's trx, before it
// reaches the connection, so work a handler left running can never write outside its delivery. A joined run whose
// rollback to its savepoint fails breaks the transaction: its own error is rethrown, and nothing commits. The server
// limits the transaction's idle time and each of its statements. Joining: tenant-db-ambient.int.spec.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkNames } from '../src/platform/background/work-name';
import type { DB } from '../src/platform/db/generated/db';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import { Dispatcher } from '../src/platform/events/dispatcher';
import { Events } from '../src/platform/events/events.service';
import { CollectingLogger } from './helpers/app';
import { insertRole, RoleNames, settingIn, storedRoles as storedRolesOf } from './helpers/ambient';
import {
  PlannedFailure,
  startBackgroundFixture,
  transactionId,
  type BackgroundFixture,
} from './helpers/background';
import { TestClock } from './helpers/clock';
import { query } from './helpers/db';
import { ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

const ENDED = 'The transaction of this context has ended';
const BROKEN = 'This transaction is broken: it cannot commit';
const LEFT_BEHIND_DELAY_MS = 50;
// A time limit the slow statement below outlasts.
const SHORT_TIME_LIMIT_MS = 300;

describe('TenantDb ambient transactions, once they end', () => {
  let fx: BackgroundFixture;
  let a: TestInstitution;
  let b: TestInstitution;
  const roleNames = new RoleNames('Ending Role');

  function newRoleName(): string {
    return roleNames.next();
  }

  async function storedRoles(
    institution: TestInstitution,
    names: readonly string[],
  ): Promise<string[]> {
    return storedRolesOf(fx.tenantDb, institution, names);
  }

  beforeAll(async () => {
    fx = await startBackgroundFixture();
    a = await seedInstitution(fx.systemDb);
    b = await seedInstitution(fx.systemDb);
    await fx.tenantDb.run(ctxFor(b), (trx) =>
      insertRole(trx, ctxFor(b), 'Role of the other school'),
    );
  });

  afterAll(async () => {
    await fx.close();
  });

  it('makes nothing ambient outside runAsAmbient', async () => {
    const ctx = ctxFor(a);
    // A plain run, as a request makes: a nested run with the same object opens its own transaction.
    const plain = await fx.tenantDb.run(ctx, async (trx) => ({
      outerId: await transactionId(trx),
      innerId: await fx.tenantDb.run(ctx, transactionId),
    }));
    expect(plain.innerId).not.toBe(plain.outerId);
    // Once runAsAmbient has returned, the same object is refused: it never opens a transaction of its own. (By the
    // Task 12 fix-round ruling on C-1; until then this test expected a transaction of its own here.)
    await fx.tenantDb.runAsAmbient(ctx, transactionId);
    await expect(fx.tenantDb.run(ctx, transactionId)).rejects.toThrow(ENDED);
    await expect(fx.tenantDb.runAsAmbient(ctx, transactionId)).rejects.toThrow(
      'A context is made ambient only once',
    );
    // Equal fields, another object: not ambient, so it opens its own transaction.
    expect(await fx.tenantDb.run({ ...ctx }, transactionId)).toMatch(/^\d+$/);
  });

  it('refuses work left running by a handler once its transaction has ended, so it writes nothing', async () => {
    const ctx = ctxFor(a);
    const late = newRoleName();
    let leftRunning: Promise<unknown> = Promise.resolve();
    await expect(
      fx.tenantDb.runAsAmbient(ctx, async () => {
        leftRunning = (async (): Promise<void> => {
          await sleep(LEFT_BEHIND_DELAY_MS);
          await fx.tenantDb.run(ctx, (trx) => insertRole(trx, ctx, late));
        })();
        leftRunning.catch(() => undefined);
        await Promise.resolve();
        throw new PlannedFailure();
      }),
    ).rejects.toThrow(PlannedFailure);
    await expect(leftRunning).rejects.toThrow(ENDED);
    expect(await storedRoles(a, [late])).toEqual([]);
  });

  it('refuses work left behind by a finished joined run, and keeps the sibling run it would have joined', async () => {
    const ctx = ctxFor(a);
    const runnerRow = newRoleName();
    const leftBehind = newRoleName();
    const sibling = newRoleName();
    let leftRunning: Promise<unknown> = Promise.resolve();
    await fx.tenantDb.runAsAmbient(ctx, async (trx) => {
      // What the runner writes itself, before the handler: the delivery record, or the job's row lock.
      await insertRole(trx, ctx, runnerRow);
      await fx.tenantDb.run(ctx, async () => {
        // Work started inside a joined run, running after that run has ended.
        setTimeout(() => {
          leftRunning = fx.tenantDb.run(ctx, async (late) => {
            await insertRole(late, ctx, leftBehind);
            throw new PlannedFailure();
          });
          leftRunning.catch(() => undefined);
        }, LEFT_BEHIND_DELAY_MS);
        await Promise.resolve();
      });
      // A later sibling run of the handler, open while the left-behind work starts.
      await fx.tenantDb.run(ctx, async (siblingTrx) => {
        await sql`select pg_sleep(0.15)`.execute(siblingTrx);
        await insertRole(siblingTrx, ctx, sibling);
        await sql`select pg_sleep(0.3)`.execute(siblingTrx);
      });
    });
    await expect(leftRunning).rejects.toThrow('Runs that share a transaction must not overlap');
    expect(await storedRoles(a, [runnerRow, leftBehind, sibling])).toEqual(
      [runnerRow, sibling].sort(),
    );
  });

  it('keeps the original error of a joined run when rolling back to its savepoint fails too', async () => {
    const lenient = createDatabase({ url: fx.testDb.url, onPoolError: () => undefined });
    try {
      const tenantDb = new TenantDb(lenient);
      const ctx = ctxFor(a);
      let inner: unknown;
      await expect(
        tenantDb.runAsAmbient(ctx, async () => {
          inner = await tenantDb
            .run(ctx, async (trx) => {
              const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(
                trx,
              );
              // The connection is ended under the joined run, so its rollback to the savepoint fails too.
              await query(fx.testDb.adminUrl, 'select pg_terminate_backend($1)', [rows[0]?.pid]);
              throw new PlannedFailure();
            })
            .catch((error: unknown) => error);
          throw new PlannedFailure();
        }),
      ).rejects.toThrow();
      expect(inner).toBeInstanceOf(PlannedFailure);
    } finally {
      await lenient.destroy();
    }
  });

  it('ends an ambient transaction left idle for 150 seconds, and limits a lock wait only where asked', async () => {
    const ctx = ctxFor(a);
    const settings = await fx.tenantDb.runAsAmbient(ctx, async (trx) => ({
      idle: await settingIn(trx, 'idle_in_transaction_session_timeout'),
      lockBefore: await settingIn(trx, 'lock_timeout'),
      lockInside: await fx.tenantDb.withLockTimeout(trx, 5_000, () =>
        settingIn(trx, 'lock_timeout'),
      ),
      lockAfter: await settingIn(trx, 'lock_timeout'),
    }));
    expect(settings).toEqual({ idle: '150s', lockBefore: '0', lockInside: '5s', lockAfter: '0' });
    const plain = await fx.tenantDb.run(ctxFor(a), (trx) =>
      settingIn(trx, 'idle_in_transaction_session_timeout'),
    );
    expect(plain).toBe('0');
  });

  it('cuts any one statement of an ambient transaction at 150 seconds, and leaves plain runs as they were', async () => {
    const ctx = ctxFor(a);
    // Above the runners' two-minute limit, so no statement of a run inside its limit is cut; below the job claim.
    expect(await fx.tenantDb.runAsAmbient(ctx, (trx) => settingIn(trx, 'statement_timeout'))).toBe(
      '150s',
    );
    // A plain run, as every request makes: the server's default, no limit.
    expect(await fx.tenantDb.run(ctxFor(a), (trx) => settingIn(trx, 'statement_timeout'))).toBe(
      '0',
    );
    // A run with the ambient context joins its transaction, so it is under the same limit.
    const handlerCtx = ctxFor(a);
    expect(
      await fx.tenantDb.runAsAmbient(handlerCtx, () =>
        fx.tenantDb.run(handlerCtx, (trx) => settingIn(trx, 'statement_timeout')),
      ),
    ).toBe('150s');
  });

  it('breaks the transaction when a rollback to a savepoint fails, even if the run error is caught', async () => {
    const ctx = ctxFor(a);
    const runnerRow = newRoleName();
    let caught: unknown;
    await expect(
      fx.tenantDb.runAsAmbient(ctx, async (trx) => {
        await insertRole(trx, ctx, runnerRow);
        caught = await fx.tenantDb
          .run(ctx, async (joined) => {
            // A run that ends the whole transaction itself: its savepoint is gone, so rolling back to it fails.
            await sql`rollback`.execute(joined);
            throw new PlannedFailure();
          })
          .catch((error: unknown) => error);
        return 'the handler returned normally';
      }),
    ).rejects.toThrow(BROKEN);
    expect(caught).toBeInstanceOf(PlannedFailure);
    expect(await storedRoles(a, [runnerRow])).toEqual([]);
  });

  it('refuses a statement of abandoned work after the time limit, before it reaches the connection', async () => {
    const statements: string[] = [];
    const logged = new Kysely<DB>({
      dialect: new PostgresDialect({ pool: new Pool({ connectionString: fx.testDb.url }) }),
      log: (event) => {
        statements.push(event.query.sql);
      },
    });
    try {
      const tenantDb = new TenantDb(logged);
      const clock = new TestClock();
      const events = new Events(clock, new WorkNames());
      const dispatcher = new Dispatcher({
        tenantDb,
        systemDb: new SystemDb(logged),
        events,
        clock,
        logger: new CollectingLogger(),
        runTimeLimitMs: SHORT_TIME_LIMIT_MS,
      });
      const late = newRoleName();
      let lateError: unknown;
      let finish: () => void = () => undefined;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      events.subscribe('ambient.slow', 'slow-statement', async (ctx) => {
        try {
          await tenantDb.run(ctx, async (trx) => {
            // Outlasts the time limit: the run is rolled back while this statement still holds the connection.
            await sql`select pg_sleep(0.8)`.execute(trx);
            try {
              await insertRole(trx, ctx, late);
            } catch (error: unknown) {
              lateError = error;
            }
          });
        } catch {
          // The run is refused too; the delivery has already failed.
        } finally {
          finish();
        }
      });
      await tenantDb.run(ctxFor(a), (trx) =>
        events.publish(trx, { type: 'ambient.slow', payload: {} }),
      );
      expect(await dispatcher.tick()).toMatchObject({ failed: 1 });
      await finished;
      expect(lateError).toBeInstanceOf(Error);
      expect(lateError instanceof Error ? lateError.message : '').toBe(ENDED);
      const rollback = statements.findIndex((statement) => /^rollback$/i.test(statement.trim()));
      expect(rollback).toBeGreaterThan(-1);
      const afterRollback = statements
        .slice(rollback + 1)
        .filter((statement) => /"platform"\."role"|savepoint/i.test(statement));
      expect(afterRollback).toEqual([]);
      expect(await storedRoles(a, [late])).toEqual([]);
    } finally {
      await logged.destroy();
    }
  });
});
