// Claims. A runner claims a due job in a short transaction of its own (for update skip locked), then runs it holding the
// job's row, after checking the claim is still its own. So two runners never run one job twice, a run that outlives its
// lock is not taken by another runner, a run whose process died is taken again once its lock lapses, and a runner that
// lost its claim neither runs the job nor writes its failure.
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { RequestContext, Tx } from '../src/platform/db/types';
import { JOB_LOCK_MS } from '../src/platform/jobs/job-runner';
import { PlannedFailure } from './helpers/background';
import { TestClock } from './helpers/clock';
import { countingJob, JobsTestBed } from './helpers/jobs';
import { createCampus, ctxFor } from './helpers/tenancy';

// How long a slow job holds its transaction, so a second runner looks for due jobs meanwhile.
const SLOW_JOB_SECONDS = 0.5;
// Far longer than a runner needs to find nothing to do, far shorter than a wait for another run's row.
const PROMPT_MS = 3_000;
const JOBS_PER_SCHOOL = 20;
const WARM_CONNECTIONS = 8;
const ROUNDS = 3;
const MAX_STEP_JITTER_MS = 15;
// Far shorter than the run's wait for its job's row.
const BRIEF_HOLD_MS = 200;
const keySchema = z.object({ key: z.string() });

/** A TenantDb that runs a hook before each run of a job, between the runner's claim and its run. */
class PausingTenantDb extends TenantDb {
  beforeRun: () => Promise<void> = () => Promise.resolve();

  override async runAsAmbient<T>(ctx: RequestContext, fn: (trx: Tx) => Promise<T>): Promise<T> {
    await this.beforeRun();
    return super.runAsAmbient(ctx, fn);
  }
}

/** What the promise gave, or 'still running' when it took longer than ms. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'still running'> {
  return Promise.race([promise, sleep(ms).then(() => 'still running' as const)]);
}

describe('claims', () => {
  let bed: JobsTestBed;

  beforeAll(async () => {
    bed = await JobsTestBed.start();
  });

  beforeEach(() => {
    bed.next();
  });

  afterAll(async () => {
    await bed.close();
  });

  it('takes a job again once the lock of a run that died has run out', async () => {
    const name = bed.newName('crashed');
    const job = countingJob();
    bed.jobs.register(name, job.handle);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    // What a run leaves when its process dies after the claim: running, locked for JOB_LOCK_MS, one attempt counted.
    await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .updateTable('platform.job')
        .set({
          status: 'running',
          attempts: 1,
          locked_until: new Date(bed.clock.now().getTime() + JOB_LOCK_MS),
        })
        .where('id', '=', id)
        .execute(),
    );
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 0 });
    bed.clock.advance(JOB_LOCK_MS);
    expect(await bed.runner.runDue()).toEqual({ done: 1, failed: 0 });
    expect(job.calls()).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'done',
      attempts: 2,
      locked_until: null,
    });
  });

  it('fails a job whose run died on its last attempt, without running it again', async () => {
    const name = bed.newName('crashed-last');
    const job = countingJob();
    bed.jobs.register(name, job.handle);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .updateTable('platform.job')
        .set({ status: 'running', attempts: 3, locked_until: bed.clock.now() })
        .where('id', '=', id)
        .execute(),
    );
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(job.calls()).toBe(0);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'failed',
      attempts: 3,
      locked_until: null,
      last_error_code: 'lock_expired',
      finished_at: bed.clock.now(),
    });
  });

  it('runs a job once when two runners run at the same time', async () => {
    const name = bed.newName('slow');
    const workers = [bed.newWorker(), bed.newWorker()];
    let calls = 0;
    for (const worker of workers) {
      worker.jobs.register(name, async (ctx) => {
        calls += 1;
        await bed.fx.tenantDb.run(ctx, async (trx) => {
          await sql`select pg_sleep(${SLOW_JOB_SECONDS})`.execute(trx);
        });
      });
    }
    const id = await workers[0]?.jobs.enqueue(ctxFor(bed.a), name, {});
    const summaries = await Promise.all(workers.map((worker) => worker.runner.runDue()));
    expect(calls).toBe(1);
    expect(summaries.map((summary) => summary.done).sort()).toEqual([0, 1]);
    expect(id).toBeDefined();
    if (id !== undefined) {
      expect(await bed.jobRow(bed.a, id)).toMatchObject({ status: 'done', attempts: 1 });
    }
  });

  it('does not let a second runner take a run that outlives its lock', async () => {
    const name = bed.newName('long');
    const workers = [bed.newWorker(), bed.newWorker()];
    const effect = `outlives its lock ${String(Date.now())}`;
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const startedOnce = new Promise<void>((resolve) => {
      started = resolve;
    });
    for (const worker of workers) {
      worker.jobs.register(name, async (ctx) => {
        calls += 1;
        await createCampus(bed.fx.tenantDb, ctx, effect);
        started();
        await gate;
      });
    }
    const [first, second] = workers;
    if (first === undefined || second === undefined) {
      throw new Error('Two workers expected');
    }
    const id = await first.jobs.enqueue(ctxFor(bed.a), name, {});
    const firstRun = first.runner.runDue();
    await startedOnce;
    bed.clock.advance(JOB_LOCK_MS + 1);
    const secondRun = second.runner.runDue();
    try {
      expect(await within(secondRun, PROMPT_MS)).toEqual({ done: 0, failed: 0 });
      expect(calls).toBe(1);
    } finally {
      release();
    }
    expect(await firstRun).toEqual({ done: 1, failed: 0 });
    await secondRun;
    expect(calls).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({ status: 'done', attempts: 1 });
    expect(await bed.campusCounts(effect)).toEqual([1]);
  });

  it('runs each of many jobs once when two runners with warm pools share them', async () => {
    const name = bed.newName('many');
    const marker = `warm-${String(Date.now())}`;
    const workers = [bed.newWorker(), bed.newWorker()];
    const calls = new Map<string, number>();
    for (const worker of workers) {
      worker.jobs.register(name, async (ctx, data) => {
        const { key } = keySchema.parse(data);
        calls.set(key, (calls.get(key) ?? 0) + 1);
        await sleep(Math.floor(Math.random() * MAX_STEP_JITTER_MS));
        await createCampus(bed.fx.tenantDb, ctx, key);
      });
    }
    for (let i = 0; i < JOBS_PER_SCHOOL; i += 1) {
      for (const school of [bed.a, bed.b]) {
        await workers[0]?.jobs.enqueue(ctxFor(school), name, {
          key: `${marker}:${school.slug}:${String(i)}`,
        });
      }
    }
    // Open connections first, so neither runner waits for a new one and the two claim at the same moments.
    await Promise.all(
      Array.from({ length: WARM_CONNECTIONS }, () =>
        bed.fx.tenantDb.run(ctxFor(bed.a), (trx) => sql`select pg_sleep(0.05)`.execute(trx)),
      ),
    );
    for (let round = 0; round < ROUNDS; round += 1) {
      await Promise.all(workers.map((worker) => worker.runner.runDue()));
    }
    const jobs = await bed.jobsNamed(name);
    expect(jobs).toHaveLength(2 * JOBS_PER_SCHOOL);
    expect(jobs.filter((job) => job.status !== 'done' || job.attempts !== 1)).toEqual([]);
    expect([...calls.values()].filter((n) => n !== 1)).toEqual([]);
    expect(calls.size).toBe(2 * JOBS_PER_SCHOOL);
    const effects = await bed.campusCounts(marker);
    expect(effects).toHaveLength(2 * JOBS_PER_SCHOOL);
    expect(effects.filter((n) => n !== 1)).toEqual([]);
  });

  it('runs a job whose row another runner briefly holds as the run begins, as a claim scan can', async () => {
    const name = bed.newName('briefly-held');
    const pausing = new PausingTenantDb(bed.fx.database);
    const first = bed.newWorker({ tenantDb: pausing });
    const job = countingJob();
    first.jobs.register(name, job.handle);
    const id = await first.jobs.enqueue(ctxFor(bed.a), name, {});
    let held: Promise<unknown> = Promise.resolve();
    // Another runner's claim scan locks a row it then finds no longer due, and keeps the lock until its transaction ends.
    pausing.beforeRun = async (): Promise<void> => {
      pausing.beforeRun = () => Promise.resolve();
      let locked: () => void = () => undefined;
      const lockTaken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      held = bed.fx.tenantDb.run(ctxFor(bed.a), async (trx) => {
        await trx
          .selectFrom('platform.job')
          .select('id')
          .where('id', '=', id)
          .forUpdate()
          .execute();
        locked();
        await sleep(BRIEF_HOLD_MS);
      });
      await lockTaken;
    };
    expect(await first.runner.runDue()).toEqual({ done: 1, failed: 0 });
    await held;
    expect(job.calls()).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({ status: 'done', attempts: 1 });
  });

  it('does not run a job whose claim another runner took again before the run began', async () => {
    const name = bed.newName('lost-claim');
    const pausing = new PausingTenantDb(bed.fx.database);
    const first = bed.newWorker({ tenantDb: pausing });
    const later = bed.newWorker({
      clock: new TestClock(new Date(bed.clock.now().getTime() + JOB_LOCK_MS)),
    });
    const job = countingJob();
    first.jobs.register(name, job.handle);
    later.jobs.register(name, job.handle);
    const id = await first.jobs.enqueue(ctxFor(bed.a), name, {});
    // Between the first runner's claim and its run, the claim lapses and the other runner takes the job and runs it.
    pausing.beforeRun = async (): Promise<void> => {
      pausing.beforeRun = () => Promise.resolve();
      expect(await later.runner.runDue()).toEqual({ done: 1, failed: 0 });
    };
    expect(await first.runner.runDue()).toEqual({ done: 0, failed: 0 });
    expect(job.calls()).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('writes no failure for a run that fails after another runner took its job', async () => {
    const name = bed.newName('lost-then-failed');
    const pausing = new PausingTenantDb(bed.fx.database);
    const first = bed.newWorker({ tenantDb: pausing });
    const later = bed.newWorker({
      clock: new TestClock(new Date(bed.clock.now().getTime() + JOB_LOCK_MS)),
    });
    const job = countingJob();
    first.jobs.register(name, job.handle);
    later.jobs.register(name, job.handle);
    const id = await first.jobs.enqueue(ctxFor(bed.a), name, {});
    // The other runner takes and finishes the job, then the first runner's run fails before it starts.
    pausing.beforeRun = async (): Promise<void> => {
      expect(await later.runner.runDue()).toEqual({ done: 1, failed: 0 });
      throw new PlannedFailure();
    };
    expect(await first.runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(job.calls()).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'done',
      attempts: 2,
      last_error_code: null,
      locked_until: null,
    });
  });
});
