// Running jobs. A job runs in the ambient transaction of its context (its school, no account, system:<name>), so its
// changes and its done status commit together. A run that throws, or passes its time limit, rolls back; the job is
// queued again after a backoff, or failed once max_attempts runs have failed.
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditService } from '../src/platform/audit/audit.service';
import { retryDelayMs } from '../src/platform/background/retry';
import { Clock } from '../src/platform/clock/clock';
import type { RequestContext } from '../src/platform/db/types';
import { PlannedFailure } from './helpers/background';
import { alwaysFails, JobsTestBed } from './helpers/jobs';
import { createCampus, ctxFor, renameCampus } from './helpers/tenancy';

const MINUTE_MS = 60_000;
// A time limit short enough for a test; the runner's own is two minutes.
const SHORT_TIME_LIMIT_MS = 300;
const LATE_STEP_MS = 150;
const EARLY_FAILURE_MS = 20;
const campusJobSchema = z.object({ id: z.uuid() });

/** A clock that throws once, at the first reading after it is armed, as if the process failed at that moment. */
class FailingOnceClock extends Clock {
  armed = false;

  constructor(private readonly inner: Clock) {
    super();
  }

  override now(): Date {
    if (this.armed) {
      this.armed = false;
      throw new PlannedFailure();
    }
    return this.inner.now();
  }
}

describe('running jobs', () => {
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

  it('audits a job change with a system actor', async () => {
    const audit = new AuditService(bed.fx.tenantDb);
    const id = await createCampus(bed.fx.tenantDb, ctxFor(bed.a), 'Old');
    bed.jobs.register('rename-campus', async (ctx, d) => {
      await renameCampus(bed.fx.tenantDb, ctx, campusJobSchema.parse(d).id, 'New');
    });
    const jobId = await bed.jobs.enqueue(ctxFor(bed.a), 'rename-campus', { id });
    expect(await bed.runner.runDue()).toEqual({ done: 1, failed: 0 });
    const history = await audit.history(ctxFor(bed.a), 'platform.campus', id);
    expect(history.at(-1)?.actor).toBe('system:rename-campus');
    expect(history.at(-1)?.new_row?.['name']).toBe('New');
    // The done status is written in the job's own transaction, under the same actor.
    const jobHistory = await audit.history(ctxFor(bed.a), 'platform.job', jobId);
    expect(jobHistory.at(-1)).toMatchObject({ action: 'update', actor: 'system:rename-campus' });
    expect(jobHistory.at(-1)?.new_row?.['status']).toBe('done');
  });

  it('retries a failing job three times then marks it failed', async () => {
    const name = bed.newName('fails');
    const failing = alwaysFails();
    bed.jobs.register(name, failing.handle);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    bed.clock.advance(retryDelayMs(1));
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    bed.clock.advance(retryDelayMs(2));
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    const failedAt = bed.clock.now();
    bed.clock.advance(retryDelayMs(3));
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 0 });
    expect(failing.calls()).toBe(3);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'failed',
      attempts: 3,
      locked_until: null,
      last_error_code: 'planned_failure',
      finished_at: failedAt,
    });
  });

  it('rolls back a failed run and queues the job again after the backoff', async () => {
    const name = bed.newName('rename-then-fail');
    const id = await createCampus(bed.fx.tenantDb, ctxFor(bed.a), 'Unchanged');
    let calls = 0;
    bed.jobs.register(name, async (ctx) => {
      calls += 1;
      await renameCampus(bed.fx.tenantDb, ctx, id, 'Changed');
      throw new PlannedFailure();
    });
    const jobId = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(await bed.campusName(id)).toBe('Unchanged');
    expect(await bed.jobRow(bed.a, jobId)).toMatchObject({
      status: 'queued',
      attempts: 1,
      run_at: new Date(bed.clock.now().getTime() + retryDelayMs(1)),
      locked_until: null,
      last_error_code: 'planned_failure',
      finished_at: null,
    });
    bed.clock.advance(retryDelayMs(1) - 1);
    await bed.runner.runDue();
    expect(calls).toBe(1);
  });

  it('rolls back the job changes when its done status cannot be written', async () => {
    const failing = new FailingOnceClock(bed.clock);
    const { jobs, runner } = bed.newWorker({ clock: failing });
    const name = bed.newName('done-fails');
    const id = await createCampus(bed.fx.tenantDb, ctxFor(bed.a), 'Before the job');
    jobs.register(name, async (ctx) => {
      await renameCampus(bed.fx.tenantDb, ctx, id, 'Written by the job');
      // The next reading of the clock is the done status's finished_at.
      failing.armed = true;
    });
    const jobId = await jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(await bed.campusName(id)).toBe('Before the job');
    expect(await bed.jobRow(bed.a, jobId)).toMatchObject({
      status: 'queued',
      attempts: 1,
      last_error_code: 'planned_failure',
    });
  });

  it('runs a job only once it is due', async () => {
    const name = bed.newName('later');
    let calls = 0;
    bed.jobs.register(name, async () => {
      calls += 1;
      await Promise.resolve();
    });
    const runAt = new Date(bed.clock.now().getTime() + MINUTE_MS);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {}, { runAt });
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 0 });
    bed.clock.advance(MINUTE_MS);
    expect(await bed.runner.runDue()).toEqual({ done: 1, failed: 0 });
    expect(calls).toBe(1);
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'done',
      attempts: 1,
      finished_at: bed.clock.now(),
    });
  });

  it('runs each job inside its own institution, with no account, as the job', async () => {
    const name = bed.newName('where');
    const seen: { ctx: RequestContext; data: unknown; user: string }[] = [];
    bed.jobs.register(name, async (ctx, data) => {
      const user = await bed.fx.tenantDb.run(ctx, async (trx) => {
        const { rows } = await sql<{ user: string }>`select current_user as "user"`.execute(trx);
        return rows[0]?.user ?? '';
      });
      seen.push({ ctx, data, user });
    });
    await bed.jobs.enqueue(ctxFor(bed.a), name, { school: 'a' });
    await bed.jobs.enqueue(ctxFor(bed.b), name, { school: 'b' });
    await bed.runner.runDue();
    const actor = `system:${name}`;
    expect(seen).toHaveLength(2);
    expect(seen).toEqual(
      expect.arrayContaining([
        {
          ctx: { institutionId: bed.a.id, accountId: null, actor },
          data: { school: 'a' },
          user: 'visionsis_app',
        },
        {
          ctx: { institutionId: bed.b.id, accountId: null, actor },
          data: { school: 'b' },
          user: 'visionsis_app',
        },
      ]),
    );
  });

  it('keeps no change from a step of a failed run that was still running when it failed', async () => {
    const name = bed.newName('raced');
    const effect = `job ledger entry ${String(Date.now())}`;
    let calls = 0;
    const lateSteps: Promise<unknown>[] = [];
    bed.jobs.register(name, async (ctx) => {
      calls += 1;
      const first = calls === 1;
      const post = (async (): Promise<void> => {
        await sleep(LATE_STEP_MS);
        await createCampus(bed.fx.tenantDb, ctx, effect);
      })();
      lateSteps.push(post.catch(() => undefined));
      // The job gives its work a time limit, as Promise.race does. It runs out on the first run only.
      const limit = (async (): Promise<void> => {
        await sleep(EARLY_FAILURE_MS);
        if (first) {
          throw new PlannedFailure();
        }
        await post;
      })();
      await Promise.race([post, limit]);
    });
    await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    await Promise.all(lateSteps);
    expect(await bed.campusCounts(effect)).toEqual([]);
    bed.clock.advance(retryDelayMs(1));
    expect(await bed.runner.runDue()).toEqual({ done: 1, failed: 0 });
    await Promise.all(lateSteps);
    expect(await bed.campusCounts(effect)).toEqual([1]);
    expect(calls).toBe(2);
  });

  it('counts the failure of a job whose error class name the failure records cannot hold', async () => {
    class Odd$Failure extends Error {}
    const name = bed.newName('throws-odd-class');
    bed.jobs.register(name, async () => {
      await Promise.resolve();
      throw new Odd$Failure('x');
    });
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await bed.runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      locked_until: null,
      last_error_code: 'unknown',
    });
  });

  it('fails a run that passes its time limit, rolling back what it wrote', async () => {
    const { jobs, runner } = bed.newWorker({ runTimeLimitMs: SHORT_TIME_LIMIT_MS });
    const name = bed.newName('hangs');
    const effect = `written before the hang ${String(Date.now())}`;
    let release: () => void = () => undefined;
    const never = new Promise<void>((resolve) => {
      release = resolve;
    });
    jobs.register(name, async (ctx) => {
      await createCampus(bed.fx.tenantDb, ctx, effect);
      await never;
    });
    const id = await jobs.enqueue(ctxFor(bed.a), name, {});
    expect(await runner.runDue()).toEqual({ done: 0, failed: 1 });
    expect(await bed.jobRow(bed.a, id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      last_error_code: 'timeout',
    });
    expect(bed.logger.textAt('warn')).toMatch(new RegExp(`${name}\\).*timeout`));
    release();
    expect(await bed.campusCounts(effect)).toEqual([]);
  });
});
