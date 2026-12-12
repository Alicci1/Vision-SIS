// The worker process (pnpm api worker): the whole app's modules without HTTP, connected as the app role, running the
// event dispatcher and the job runner every tick, one handler at a time, until it is told to stop. A stop lets the
// handler in hand finish, then the loop ends. The loop itself, with its steps stood in for: worker-loop.spec.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantDb } from '../src/platform/db/tenant-db';
import { Events } from '../src/platform/events/events.service';
import { Jobs } from '../src/platform/jobs/jobs.service';
import { createWorker } from '../src/worker';
import { WORKER_TICK_MS } from '../src/worker-loop';
import { CollectingLogger, testConfig } from './helpers/app';
import { startBackgroundFixture, type BackgroundFixture } from './helpers/background';
import { query } from './helpers/db';
import { createCampus, ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

const WAIT_LIMIT_MS = 5_000;
const POLL_MS = 50;
// How long the job in hand still works after the stop.
const DRAIN_MS = 300;

describe('worker', () => {
  let fx: BackgroundFixture;
  let a: TestInstitution;

  beforeAll(async () => {
    fx = await startBackgroundFixture();
    a = await seedInstitution(fx.systemDb);
  });

  afterAll(async () => {
    await fx.close();
  });

  it('runs due jobs and events as the app role, then stops when told to', async () => {
    const worker = await createWorker(testConfig(fx.testDb), { logger: new CollectingLogger() });
    const stop = new AbortController();
    const users: string[] = [];
    let eventCalls = 0;
    try {
      const tenantDb = worker.app.get(TenantDb);
      const events = worker.app.get(Events);
      const jobs = worker.app.get(Jobs);
      events.subscribe('worker.checked', 'worker-event', async () => {
        eventCalls += 1;
        await Promise.resolve();
      });
      // The job publishes an event in its own transaction, which the dispatcher delivers on a later tick.
      jobs.register('worker-check', async (ctx) => {
        await tenantDb.run(ctx, async (trx) => {
          await events.publish(trx, { type: 'worker.checked', payload: {} });
          const { rows } = await sql<{ user: string }>`select current_user as "user"`.execute(trx);
          users.push(rows[0]?.user ?? '');
        });
      });
      await jobs.enqueue(ctxFor(a), 'worker-check', {});
      const running = worker.run(stop.signal);
      for (let waited = 0; eventCalls === 0 && waited < WAIT_LIMIT_MS; waited += POLL_MS) {
        await sleep(POLL_MS);
      }
      stop.abort();
      await running;
    } finally {
      await worker.close();
    }
    expect(users).toEqual(['visionsis_app']);
    expect(eventCalls).toBe(1);
  });

  it('stops when told to while idle, without waiting for the next tick', async () => {
    const worker = await createWorker(testConfig(fx.testDb), { logger: new CollectingLogger() });
    try {
      const stop = new AbortController();
      const running = worker.run(stop.signal);
      await sleep(POLL_MS);
      const asked = Date.now();
      stop.abort();
      await running;
      expect(Date.now() - asked).toBeLessThan(WORKER_TICK_MS);
    } finally {
      await worker.close();
    }
  });

  it('finishes the job in hand when told to stop, and starts no other', async () => {
    const worker = await createWorker(testConfig(fx.testDb), { logger: new CollectingLogger() });
    const stop = new AbortController();
    const effect = `drained ${String(Date.now())}`;
    let secondCalls = 0;
    try {
      const tenantDb = worker.app.get(TenantDb);
      const jobs = worker.app.get(Jobs);
      jobs.register('drain-first', async (ctx) => {
        stop.abort();
        await sleep(DRAIN_MS);
        await createCampus(tenantDb, ctx, effect);
      });
      jobs.register('drain-second', async () => {
        secondCalls += 1;
        await Promise.resolve();
      });
      await jobs.enqueue(ctxFor(a), 'drain-first', {});
      await sleep(1);
      await jobs.enqueue(ctxFor(a), 'drain-second', {});
      await worker.run(stop.signal);
    } finally {
      await worker.close();
    }
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select name, status, attempts from platform.job where name like 'drain-%' order by name`,
    );
    expect(rows).toEqual([
      { name: 'drain-first', status: 'done', attempts: 1 },
      { name: 'drain-second', status: 'queued', attempts: 0 },
    ]);
    expect(secondCalls).toBe(0);
    const campuses = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from platform.campus where name = $1',
      [effect],
    );
    expect(campuses.rows).toEqual([{ n: 1 }]);
  });

  it('keeps one registry of names for the handlers and the jobs of the whole app', async () => {
    const worker = await createWorker(testConfig(fx.testDb), { logger: new CollectingLogger() });
    try {
      const noop = async (): Promise<void> => {
        await Promise.resolve();
      };
      worker.app.get(Events).subscribe('worker.named', 'one-name', noop);
      expect(() => {
        worker.app.get(Jobs).register('one-name', noop);
      }).toThrow('already used');
    } finally {
      await worker.close();
    }
  });
});
