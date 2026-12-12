import { Logger, type LoggerService } from '@nestjs/common';
import { allInstitutionIds } from '../background/institution-ids';
import { parseJsonObject, type JsonObject } from '../background/json-object';
import { failureCodeOf, retryDelayMs } from '../background/retry';
import { RUN_TIME_LIMIT_MS, withinTimeLimit } from '../background/time-limit';
import { workContext } from '../background/work-name';
import type { Clock } from '../clock/clock';
import type { SystemDb } from '../db/system-db';
import { isLockNotAvailable } from '../db/lock-not-available';
import type { TenantDb } from '../db/tenant-db';
import { parseJobId, type InstitutionId, type JobId } from '../ids';
import type { Jobs } from './jobs.service';

/** How long a claim lasts. A run still alive holds its job's row, so this matters only once its process has died. */
export const JOB_LOCK_MS = 5 * 60_000;
/** The most jobs of one institution a pass runs; the rest wait for the next pass. */
const JOBS_PER_INSTITUTION = 100;
/**
 * How long a run waits for its job's row. Another runner's claim scan can hold it for a few milliseconds (a row it locks
 * and then finds no longer due stays locked until its transaction ends); another runner's run of the job holds it for
 * the whole run, and then this run has lost its claim.
 */
const RUN_ROW_LOCK_LIMIT_MS = 5_000;
/** The runner's own bookkeeping is recorded as system:job-runner. */
const RUNNER_NAME = 'job-runner';
/** Recorded for a job whose run died on its last attempt. */
const LOCK_EXPIRED = 'lock_expired';

/** What the runner, the worker, and tests need to build one. */
export interface JobRunnerOptions {
  readonly tenantDb: TenantDb;
  readonly systemDb: SystemDb;
  readonly jobs: Jobs;
  readonly clock: Clock;
  /** Where failures are reported. A Nest logger named after the class when absent. */
  readonly logger?: LoggerService;
  /** How long a job may run. RUN_TIME_LIMIT_MS (two minutes, below JOB_LOCK_MS) when absent. */
  readonly runTimeLimitMs?: number;
}

/** What one pass did: jobs done, and failed runs (retried later or failed for good). */
export interface JobRunSummary {
  readonly done: number;
  readonly failed: number;
}

/** A job the runner has claimed: running, locked, its attempt counted. */
interface ClaimedJob {
  readonly id: JobId;
  readonly institutionId: InstitutionId;
  readonly name: string;
  readonly data: JsonObject;
  /** The attempts counted, this one included. */
  readonly attempts: number;
  readonly maxAttempts: number;
}

type Claim =
  | { readonly kind: 'claimed'; readonly job: ClaimedJob }
  | { readonly kind: 'expired' }
  | { readonly kind: 'none' };

/** How a run ends: done, failed (its changes rolled back), or lost to another runner that took the job meanwhile. */
type RunOutcome = 'done' | 'failed' | 'lost';

/**
 * Runs due jobs, one at a time. A claim is a short transaction of its own: it takes a due job with for update skip
 * locked, marks it running, locks it for JOB_LOCK_MS and counts the attempt. The run is another transaction, the
 * ambient one of the job's context: it holds the job's row, runs the job within its time limit, and sets done, so the
 * job's changes and its status commit together. A failed run rolls back, and a transaction of its own queues the job again after a backoff,
 * or fails it once max_attempts runs have failed. Never logs job data or an error message: only ids, names and codes.
 */
export class JobRunner {
  readonly #tenantDb: TenantDb;
  readonly #systemDb: SystemDb;
  readonly #jobs: Jobs;
  readonly #clock: Clock;
  readonly #logger: LoggerService;
  readonly #runTimeLimitMs: number;

  constructor(options: JobRunnerOptions) {
    this.#tenantDb = options.tenantDb;
    this.#systemDb = options.systemDb;
    this.#jobs = options.jobs;
    this.#clock = options.clock;
    this.#logger = options.logger ?? new Logger(JobRunner.name);
    this.#runTimeLimitMs = options.runTimeLimitMs ?? RUN_TIME_LIMIT_MS;
  }

  /**
   * Runs the due jobs registered here, of every institution, until none is due. A job is due when queued with its run
   * time passed, or running with its claim lapsed (its run died). Once the signal aborts, stops after the job in hand.
   */
  async runDue(signal?: AbortSignal): Promise<JobRunSummary> {
    const names = this.#jobs.registeredNames();
    let done = 0;
    let failed = 0;
    if (names.length === 0) {
      return { done, failed };
    }
    for (const institutionId of await allInstitutionIds(this.#systemDb)) {
      for (let taken = 0; taken < JOBS_PER_INSTITUTION; taken += 1) {
        if (signal?.aborted === true) {
          return { done, failed };
        }
        const claim = await this.claim(institutionId, names);
        if (claim.kind === 'none') {
          break;
        }
        const outcome: RunOutcome = claim.kind === 'expired' ? 'failed' : await this.run(claim.job);
        done += outcome === 'done' ? 1 : 0;
        failed += outcome === 'failed' ? 1 : 0;
      }
    }
    return { done, failed };
  }

  /**
   * Claims the institution's next due job, in a transaction of its own. A lapsed claim on the job's last attempt fails
   * the job instead: its run died, and it may not run again.
   */
  private async claim(institutionId: InstitutionId, names: readonly string[]): Promise<Claim> {
    return this.#tenantDb.run(workContext(institutionId, RUNNER_NAME), async (trx) => {
      const now = this.#clock.now();
      const row = await trx
        .selectFrom('platform.job')
        .select(['id', 'name', 'data', 'status', 'attempts', 'max_attempts'])
        .where('name', 'in', names)
        .where((eb) =>
          eb.or([
            eb.and([eb('status', '=', 'queued'), eb('run_at', '<=', now)]),
            eb.and([eb('status', '=', 'running'), eb('locked_until', '<=', now)]),
          ]),
        )
        .orderBy('run_at')
        .orderBy('id')
        .limit(1)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (row === undefined) {
        return { kind: 'none' };
      }
      if (row.status === 'running' && row.attempts >= row.max_attempts) {
        await trx
          .updateTable('platform.job')
          .set({
            status: 'failed',
            locked_until: null,
            finished_at: now,
            last_error_code: LOCK_EXPIRED,
          })
          .where('id', '=', row.id)
          .execute();
        this.#logger.warn(`Job ${row.id} (${row.name}) failed: ${LOCK_EXPIRED}`);
        return { kind: 'expired' };
      }
      const claimed = await trx
        .updateTable('platform.job')
        .set((eb) => ({
          status: 'running',
          locked_until: new Date(now.getTime() + JOB_LOCK_MS),
          attempts: eb('attempts', '+', 1),
        }))
        .where('id', '=', row.id)
        .returning('attempts')
        .executeTakeFirstOrThrow();
      const data = parseJsonObject(row.data);
      if (data === null) {
        // The database refuses data that is not an object, so this is never reached.
        throw new Error('A job holds data that is not a JSON object');
      }
      return {
        kind: 'claimed',
        job: {
          id: parseJobId(row.id),
          institutionId,
          name: row.name,
          data,
          attempts: claimed.attempts,
          maxAttempts: row.max_attempts,
        },
      };
    });
  }

  /**
   * Runs the claimed job in the ambient transaction of its context, holding its row so no claim can take it while it
   * runs. Lost when the claim lapsed and another runner took the job meanwhile: the row is held by that runner's run, or
   * no longer running at this attempt.
   */
  private async run(job: ClaimedJob): Promise<RunOutcome> {
    const ctx = workContext(job.institutionId, job.name);
    try {
      return await this.#tenantDb.runAsAmbient(ctx, async (trx): Promise<RunOutcome> => {
        let held: { status: string; attempts: number } | undefined;
        try {
          held = await this.#tenantDb.withLockTimeout(trx, RUN_ROW_LOCK_LIMIT_MS, () =>
            trx
              .selectFrom('platform.job')
              .select(['status', 'attempts'])
              .where('id', '=', job.id)
              .forUpdate()
              .executeTakeFirst(),
          );
        } catch (error: unknown) {
          if (isLockNotAvailable(error)) {
            // Another runner is running the job: this claim was lost. Nothing was written, nothing commits.
            return 'lost';
          }
          throw error;
        }
        if (held?.status !== 'running' || held.attempts !== job.attempts) {
          return 'lost';
        }
        const handler = this.#jobs.handlerOf(job.name);
        if (handler === undefined) {
          // Claims take only registered names, and nothing unregisters one.
          throw new Error('The claimed job is not registered');
        }
        // A run past its time limit throws here, inside its transaction, which rolls back.
        await withinTimeLimit(handler(ctx, job.data), this.#runTimeLimitMs);
        await trx
          .updateTable('platform.job')
          .set({ status: 'done', locked_until: null, finished_at: this.#clock.now() })
          .where('id', '=', job.id)
          .execute();
        return 'done';
      });
    } catch (error: unknown) {
      await this.recordFailure(job, failureCodeOf(error));
      return 'failed';
    }
  }

  /** Queues the job again after the backoff, or fails it on its last attempt. In a transaction of its own. */
  private async recordFailure(job: ClaimedJob, code: string): Promise<void> {
    const now = this.#clock.now();
    const final = job.attempts >= job.maxAttempts;
    await this.#tenantDb.run(workContext(job.institutionId, RUNNER_NAME), (trx) =>
      trx
        .updateTable('platform.job')
        .set(
          final
            ? { status: 'failed', locked_until: null, finished_at: now, last_error_code: code }
            : {
                status: 'queued',
                locked_until: null,
                run_at: new Date(now.getTime() + retryDelayMs(job.attempts)),
                last_error_code: code,
              },
        )
        .where('id', '=', job.id)
        .where('status', '=', 'running')
        .where('attempts', '=', job.attempts)
        .execute(),
    );
    this.#logger.warn(
      `Job ${job.id} (${job.name}) failed on attempt ${String(job.attempts)} of ${String(job.maxAttempts)}: ${code}`,
    );
  }
}
