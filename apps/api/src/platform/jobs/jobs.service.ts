import { parseJsonObject } from '../background/json-object';
import { isWorkName, WorkNames } from '../background/work-name';
import type { Clock } from '../clock/clock';
import type { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { parseJobId, type JobId } from '../ids';

/**
 * Runs one job inside its institution, under ctx (no account, actor system:<job name>). data is the JSON object it was
 * enqueued with, to be parsed before use. A TenantDb.run with this very ctx joins the run's transaction, so the job's
 * changes commit together with its done status, or not at all when it throws.
 */
export type JobHandler = (ctx: RequestContext, data: unknown) => Promise<void>;

/** When a job may run. */
export interface EnqueueOptions {
  /** Not before this time. Now, by the app's clock, when absent. */
  readonly runAt?: Date;
}

/**
 * Background jobs, kept in the tenant table platform.job: our own PostgreSQL queue, audited and under row security like
 * every school table. Jobs are registered in code, at start-up, in every process that enqueues or runs them; the
 * worker's JobRunner runs them.
 */
export class Jobs {
  readonly #handlers = new Map<string, JobHandler>();

  /** names is the app's one registry of handler and job names; a new one when absent. */
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
    private readonly names: WorkNames = new WorkNames(),
  ) {}

  /**
   * Registers a job under name: lowercase words joined by hyphens, at most 63 characters, used by no other job or
   * handler and not reserved. The audit log records the job's changes as system:<name>.
   *
   * A job writes only through the ctx it is given: a TenantDb.run with any other context, even a copy of it or a
   * service's own context for the same school, is a transaction of its own, not part of the run: it commits even when
   * the run fails, and a write of it to a row the run holds waits until the run ends (a known gap). A run that passes
   * two minutes fails, its transaction rolled back, and is retried like any failure.
   *
   * Throws for a name outside the format, a reserved name, and a name already used.
   */
  register(name: string, fn: JobHandler): void {
    this.names.reserve('job', name);
    this.#handlers.set(name, fn);
  }

  /**
   * Queues a run of the registered job for the context's institution, at runAt or now, and returns its id. Inside the
   * ambient transaction of a handler or job with this ctx, it is queued in that transaction. Anywhere else it is queued
   * in a transaction of its own, which is not part of the caller's change: a module that needs "a job if and only if the
   * change is saved" publishes an event in the change's transaction, and a handler of that event enqueues the job. data
   * carries ids, not personal data: it is kept in the queue and in the audit log, and the job reads what it needs
   * through the ids. Throws for a name not registered here, or data that is not a JSON object.
   */
  async enqueue(
    ctx: RequestContext,
    name: string,
    data: object,
    options: EnqueueOptions = {},
  ): Promise<JobId> {
    if (!isWorkName(name)) {
      throw new Error('Invalid job name');
    }
    if (!this.#handlers.has(name)) {
      throw new Error(`No job is registered as ${name}`);
    }
    const parsed = parseJsonObject(data);
    if (parsed === null) {
      throw new Error('Invalid job data: expected a JSON object');
    }
    const now = this.clock.now();
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .insertInto('platform.job')
        .values({
          institution_id: ctx.institutionId,
          name,
          data: JSON.stringify(parsed),
          run_at: options.runAt ?? now,
          created_at: now,
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
    );
    return parseJobId(row.id);
  }

  /** The handler registered under name. For the runner. */
  handlerOf(name: string): JobHandler | undefined {
    return this.#handlers.get(name);
  }

  /** Every registered name: the runner claims only jobs it can run. */
  registeredNames(): string[] {
    return [...this.#handlers.keys()];
  }
}
