import { WorkNames } from '../../src/platform/background/work-name';
import type { Clock } from '../../src/platform/clock/clock';
import type { TenantDb } from '../../src/platform/db/tenant-db';
import type { JobId } from '../../src/platform/ids';
import { JobRunner, type JobRunnerOptions } from '../../src/platform/jobs/job-runner';
import { Jobs, type JobHandler } from '../../src/platform/jobs/jobs.service';
import { CollectingLogger } from './app';
import { PlannedFailure, startBackgroundFixture, type BackgroundFixture } from './background';
import { TestClock } from './clock';
import { query } from './db';
import { ctxFor, seedInstitution, type TestInstitution } from './tenancy';

/** A job row as the app reads it. */
export interface JobRow {
  readonly institution_id: string;
  readonly name: string;
  readonly data: unknown;
  readonly status: string;
  readonly run_at: Date;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly locked_until: Date | null;
  readonly last_error_code: string | null;
  readonly created_at: Date;
  readonly finished_at: Date | null;
}

/** A worker process's jobs side: its own registry of jobs and a runner over it. */
export interface JobsWorker {
  readonly jobs: Jobs;
  readonly runner: JobRunner;
}

/** What a test may change about a runner: its clock, its TenantDb and its time limit. */
export interface RunnerTuning {
  readonly clock?: Clock;
  readonly tenantDb?: TenantDb;
  readonly runTimeLimitMs?: JobRunnerOptions['runTimeLimitMs'];
}

/** A job that counts its runs and always fails. */
export function alwaysFails(): { calls: () => number; handle: JobHandler } {
  let calls = 0;
  return {
    calls: () => calls,
    handle: async (): Promise<void> => {
      calls += 1;
      await Promise.resolve();
      throw new PlannedFailure();
    },
  };
}

/** A job that counts its runs and does nothing else. */
export function countingJob(): { calls: () => number; handle: JobHandler } {
  let calls = 0;
  return {
    calls: () => calls,
    handle: async (): Promise<void> => {
      calls += 1;
      await Promise.resolve();
    },
  };
}

/**
 * The database, two schools, and for each test a fresh clock, logger and worker, for the jobs spec files. Job names are
 * new in every test, so jobs left by one test are never run by another. Call start in beforeAll, next in beforeEach and
 * close in afterAll.
 */
export class JobsTestBed {
  clock = new TestClock();
  logger = new CollectingLogger();
  jobs: Jobs;
  runner: JobRunner;
  #nameCount = 0;

  private constructor(
    readonly fx: BackgroundFixture,
    readonly a: TestInstitution,
    readonly b: TestInstitution,
  ) {
    const worker = this.newWorker();
    this.jobs = worker.jobs;
    this.runner = worker.runner;
  }

  /** Starts the database and seeds the two schools. */
  static async start(): Promise<JobsTestBed> {
    const fx = await startBackgroundFixture();
    return new JobsTestBed(
      fx,
      await seedInstitution(fx.systemDb),
      await seedInstitution(fx.systemDb),
    );
  }

  /** A new clock, logger and worker for the next test. */
  next(): void {
    this.clock = new TestClock();
    this.logger = new CollectingLogger();
    const worker = this.newWorker();
    this.jobs = worker.jobs;
    this.runner = worker.runner;
  }

  /** A job name not used before in this file. */
  newName(prefix: string): string {
    this.#nameCount += 1;
    return `${prefix}-${String(this.#nameCount)}`;
  }

  /** A runner over its own registry of jobs, as another worker process would have. */
  newWorker(tuning: RunnerTuning = {}): JobsWorker {
    const tenantDb = tuning.tenantDb ?? this.fx.tenantDb;
    const clock = tuning.clock ?? this.clock;
    const jobs = new Jobs(tenantDb, clock, new WorkNames());
    return {
      jobs,
      runner: new JobRunner({
        tenantDb,
        systemDb: this.fx.systemDb,
        jobs,
        clock,
        logger: this.logger,
        ...(tuning.runTimeLimitMs === undefined ? {} : { runTimeLimitMs: tuning.runTimeLimitMs }),
      }),
    };
  }

  /** The job's row, read as the app in the school's transaction. */
  async jobRow(school: TestInstitution, id: JobId): Promise<JobRow> {
    return this.fx.tenantDb.run(ctxFor(school), (trx) =>
      trx
        .selectFrom('platform.job')
        .select([
          'institution_id',
          'name',
          'data',
          'status',
          'run_at',
          'attempts',
          'max_attempts',
          'locked_until',
          'last_error_code',
          'created_at',
          'finished_at',
        ])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );
  }

  /** The rows of every job with the name, of any school, read as the superuser. */
  async jobsNamed(name: string): Promise<{ status: string; attempts: number }[]> {
    const { rows } = await query(
      this.fx.testDb.adminUrl,
      'select status, attempts from platform.job where name = $1',
      [name],
    );
    return rows.map((row) => ({
      status: typeof row['status'] === 'string' ? row['status'] : '',
      attempts: typeof row['attempts'] === 'number' ? row['attempts'] : -1,
    }));
  }

  /** How many campuses of any school have names starting with the prefix, per name, read as the superuser. */
  async campusCounts(prefix: string): Promise<number[]> {
    const { rows } = await query(
      this.fx.testDb.adminUrl,
      'select count(*)::int as n from platform.campus where starts_with(name, $1) group by name',
      [prefix],
    );
    return rows.map((row) => (typeof row['n'] === 'number' ? row['n'] : 0));
  }

  /** The name of a campus of school a. */
  async campusName(id: string): Promise<string> {
    const row = await this.fx.tenantDb.run(ctxFor(this.a), (trx) =>
      trx
        .selectFrom('platform.campus')
        .select('name')
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    );
    return row.name;
  }

  async close(): Promise<void> {
    await this.fx.close();
  }
}
