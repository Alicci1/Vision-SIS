import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Database, Tx } from '../src/platform/db/types';
import { parseInstitutionId } from '../src/platform/ids';
import { failOnPoolError, query, startTestDb, type TestDb } from './helpers/db';
import { ctxFor } from './helpers/tenancy';

// Generous, so a loaded CI runner does not turn a slow socket event into a failure.
const POOL_ERROR_WAIT = { timeout: 5_000 };
// Short, so the test does not wait long. The app's pools wait DEFAULT_CONNECTION_TIMEOUT_MS.
const SHORT_CONNECTION_WAIT_MS = 200;
// Room for a loaded runner: a run that hangs instead of failing goes far past this.
const CONNECTION_WAIT_MARGIN_MS = 2_000;
// Holding a dead connection lets its closed-socket error arrive while it is still checked out.
// Correct code reports once however long the hold, so this cannot cause a false failure.
const DEAD_CONNECTION_HOLD_MS = 250;
const CTX = ctxFor({ id: parseInstitutionId(randomUUID()) });

type Run = (db: Database, fn: (trx: Tx) => Promise<number>) => Promise<number>;
const RUNS: [string, Run][] = [
  ['SystemDb', (db, fn) => new SystemDb(db).run(fn)],
  ['TenantDb', (db, fn) => new TenantDb(db).run(CTX, fn)],
];

const pidSchema = z.object({ pid: z.number() });

async function backendPid(db: Database): Promise<number> {
  const { rows } = await sql`select pg_backend_pid() as pid`.execute(db);
  return pidSchema.parse(rows[0]).pid;
}

/** A one-connection pool whose pool errors are collected rather than thrown. */
function createCollectingDatabase(url: string): { db: Database; poolErrors: Error[] } {
  const poolErrors: Error[] = [];
  const db = createDatabase({
    url,
    maxConnections: 1,
    onPoolError: (error) => {
      poolErrors.push(error);
    },
  });
  return { db, poolErrors };
}

describe('connection pool', () => {
  let testDb: TestDb;

  async function terminateBackend(pid: number): Promise<void> {
    const killed = await query(testDb.adminUrl, 'select pg_terminate_backend($1) as killed', [pid]);
    expect(killed.rows).toEqual([{ killed: true }]);
  }

  beforeAll(async () => {
    testDb = await startTestDb();
  });

  afterAll(async () => {
    await testDb.stop();
  });

  it('reports an error on an idle connection instead of crashing, and keeps serving', async () => {
    const { db, poolErrors } = createCollectingDatabase(testDb.url);
    try {
      const tenantDb = new TenantDb(db);
      const idlePid = await tenantDb.run(CTX, backendPid);

      await terminateBackend(idlePid);
      await vi.waitFor(() => {
        expect(poolErrors).toHaveLength(1);
      }, POOL_ERROR_WAIT);

      const nextPid = await tenantDb.run(CTX, backendPid);
      expect(nextPid).not.toBe(idlePid);
      // Still one: the later errors from the same dead connection are not reported again.
      expect(poolErrors).toHaveLength(1);
      expect(poolErrors[0]?.message).toMatch(/terminating connection/);
    } finally {
      await db.destroy();
    }
  });

  it('fails a run that waits past the limit for a pooled connection, instead of hanging', async () => {
    const db = createDatabase({
      url: testDb.url,
      maxConnections: 1,
      connectionTimeoutMillis: SHORT_CONNECTION_WAIT_MS,
      onPoolError: failOnPoolError,
    });
    try {
      const tenantDb = new TenantDb(db);
      let release = (): void => undefined;
      let holding = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const isHolding = new Promise<void>((resolve) => {
        holding = resolve;
      });
      // Holds the pool's only connection until released.
      const holder = tenantDb.run(CTX, async (trx) => {
        holding();
        await released;
        return backendPid(trx);
      });
      await isHolding;

      const waitStart = performance.now();
      await expect(tenantDb.run(CTX, backendPid)).rejects.toThrow(
        /timeout exceeded when trying to connect/,
      );
      const waited = performance.now() - waitStart;
      expect(waited).toBeGreaterThanOrEqual(SHORT_CONNECTION_WAIT_MS / 2);
      expect(waited).toBeLessThan(SHORT_CONNECTION_WAIT_MS + CONNECTION_WAIT_MARGIN_MS);

      release();
      const holderPid = await holder;
      // The connection is free again, so the pool serves the next run on it.
      expect(await tenantDb.run(CTX, backendPid)).toBe(holderPid);
    } finally {
      await db.destroy();
    }
  });

  it.each(RUNS)(
    'reports a connection ended inside %s.run once, rejects the run, and keeps serving',
    async (_name, run) => {
      const { db, poolErrors } = createCollectingDatabase(testDb.url);
      try {
        let deadPid: number | undefined;
        const attempt = run(db, async (trx) => {
          deadPid = await backendPid(trx);
          await terminateBackend(deadPid);
          await vi.waitFor(() => {
            expect(poolErrors).toHaveLength(1);
          }, POOL_ERROR_WAIT);
          await sleep(DEAD_CONNECTION_HOLD_MS);
          return backendPid(trx);
        });
        await expect(attempt).rejects.toThrow(/not queryable|terminat/i);

        const nextPid = await run(db, backendPid);
        expect(nextPid).not.toBe(deadPid);
        expect(poolErrors).toHaveLength(1);
        expect(poolErrors[0]?.message).toMatch(/terminating connection/);
      } finally {
        await db.destroy();
      }
    },
  );
});
