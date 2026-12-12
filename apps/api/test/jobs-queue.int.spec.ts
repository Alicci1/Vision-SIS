// The job queue: the tenant table platform.job, our own PostgreSQL queue. Enqueueing writes a job of a registered name
// with JSON-object data for the context's school; the database checks names, statuses and codes too, and the app role
// has only the grants the queue needs. Runs: jobs-runs.int.spec.ts; claims: jobs-claims.int.spec.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { JobHandler } from '../src/platform/jobs/jobs.service';
import { PlannedFailure } from './helpers/background';
import { query } from './helpers/db';
import { JobsTestBed } from './helpers/jobs';
import { ctxFor } from './helpers/tenancy';

const MINUTE_MS = 60_000;
const noop: JobHandler = async () => {
  await Promise.resolve();
};

describe('the job queue', () => {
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

  it('enqueues a job with its data, due now unless a time is given', async () => {
    const name = bed.newName('enqueued');
    bed.jobs.register(name, noop);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, { campusId: 'c1' });
    expect(await bed.jobRow(bed.a, id)).toEqual({
      institution_id: bed.a.id,
      name,
      data: { campusId: 'c1' },
      status: 'queued',
      run_at: bed.clock.now(),
      attempts: 0,
      max_attempts: 3,
      locked_until: null,
      last_error_code: null,
      created_at: bed.clock.now(),
      finished_at: null,
    });
    const later = new Date(bed.clock.now().getTime() + MINUTE_MS);
    const laterId = await bed.jobs.enqueue(ctxFor(bed.a), name, {}, { runAt: later });
    expect((await bed.jobRow(bed.a, laterId)).run_at).toEqual(later);
  });

  it('refuses names outside the format, reserved names, a second registration, unregistered names and data that is not JSON', async () => {
    for (const name of [
      '',
      'Upper',
      '1-starts-with-digit',
      'under_score',
      'dot.ted',
      'a'.repeat(64),
    ]) {
      expect(() => {
        bed.jobs.register(name, noop);
      }).toThrow('Invalid job name');
    }
    for (const name of ['event-dispatcher', 'job-runner', 'sign-in-throttle-cleanup']) {
      expect(() => {
        bed.jobs.register(name, noop);
      }).toThrow('is reserved');
    }
    const name = bed.newName('once');
    bed.jobs.register(name, noop);
    expect(() => {
      bed.jobs.register(name, noop);
    }).toThrow('already used');
    await expect(bed.jobs.enqueue(ctxFor(bed.a), bed.newName('unregistered'), {})).rejects.toThrow(
      'No job is registered',
    );
    await expect(bed.jobs.enqueue(ctxFor(bed.a), name, { when: new Date() })).rejects.toThrow(
      'Invalid job data',
    );
    await expect(bed.jobs.enqueue(ctxFor(bed.a), name, [1, 2])).rejects.toThrow('Invalid job data');
  });

  it('checks the job name and status in the database too', async () => {
    await expect(
      bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
        trx
          .insertInto('platform.job')
          .values({
            institution_id: bed.a.id,
            name: 'Not_Valid',
            data: '{}',
            run_at: bed.clock.now(),
            created_at: bed.clock.now(),
          })
          .execute(),
      ),
    ).rejects.toThrow(/job_name_format/);
    const name = bed.newName('checked');
    bed.jobs.register(name, noop);
    const id = await bed.jobs.enqueue(ctxFor(bed.a), name, {});
    await expect(
      bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
        trx.updateTable('platform.job').set({ status: 'paused' }).where('id', '=', id).execute(),
      ),
    ).rejects.toThrow(/job_status_known/);
  });

  it('never logs job data or an error message, only the error code', async () => {
    const dataMarker = 'data-marker-3b8d';
    const messageMarker = 'message-marker-c4e2';
    const name = bed.newName('logs-nothing-private');
    bed.jobs.register(name, async () => {
      await Promise.resolve();
      throw new PlannedFailure(messageMarker);
    });
    await bed.jobs.enqueue(ctxFor(bed.a), name, { note: dataMarker });
    await bed.runner.runDue();
    const logged = bed.logger.allText();
    expect(logged).toContain('planned_failure');
    expect(logged).not.toContain(dataMarker);
    expect(logged).not.toContain(messageMarker);
  });

  it('gives the app role only the grants the queue needs', async () => {
    const tables = await query(
      bed.fx.testDb.adminUrl,
      `select privilege_type::text as privilege
       from information_schema.role_table_grants
       where grantee = 'visionsis_app' and table_schema = 'platform' and table_name = 'job'
       order by 1`,
    );
    expect(tables.rows).toEqual([{ privilege: 'SELECT' }]);
    const columns = await query(
      bed.fx.testDb.adminUrl,
      `select column_name::text as "column", privilege_type::text as privilege
       from information_schema.column_privileges
       where grantee = 'visionsis_app' and table_schema = 'platform' and table_name = 'job'
         and privilege_type in ('INSERT', 'UPDATE')
       order by 2, 1`,
    );
    expect(columns.rows).toEqual([
      { column: 'created_at', privilege: 'INSERT' },
      { column: 'data', privilege: 'INSERT' },
      { column: 'institution_id', privilege: 'INSERT' },
      { column: 'name', privilege: 'INSERT' },
      { column: 'run_at', privilege: 'INSERT' },
      { column: 'attempts', privilege: 'UPDATE' },
      { column: 'finished_at', privilege: 'UPDATE' },
      { column: 'last_error_code', privilege: 'UPDATE' },
      { column: 'locked_until', privilege: 'UPDATE' },
      { column: 'run_at', privilege: 'UPDATE' },
      { column: 'status', privilege: 'UPDATE' },
    ]);
  });
});
