import { setTimeout as sleep } from 'node:timers/promises';
import type { LoggerService } from '@nestjs/common';
import { failureCodeOf } from './platform/background/retry';
import type { Dispatcher } from './platform/events/dispatcher';
import type { JobRunner } from './platform/jobs/job-runner';

/** How long the worker rests between two rounds of work. */
export const WORKER_TICK_MS = 1_000;

/** What the loop runs every tick, and where it logs. */
export interface WorkerLoop {
  readonly dispatcher: Pick<Dispatcher, 'tick'>;
  readonly jobRunner: Pick<JobRunner, 'runDue'>;
  readonly logger: LoggerService;
}

/** Runs one round of one kind of work. A failure is logged by its code alone, and the loop carries on. */
async function runStep(
  loop: WorkerLoop,
  name: string,
  work: () => Promise<unknown>,
): Promise<void> {
  try {
    await work();
  } catch (error: unknown) {
    loop.logger.error(`Worker step ${name} failed: ${failureCodeOf(error)}`);
  }
}

/** Waits for the next round, or less when the signal aborts meanwhile. */
async function rest(signal: AbortSignal): Promise<void> {
  try {
    await sleep(WORKER_TICK_MS, undefined, { signal });
  } catch (error: unknown) {
    if (!signal.aborted) {
      throw error;
    }
  }
}

/**
 * Every tick: delivers due events, then runs due jobs, one handler at a time, since a handler may hold one connection
 * and open one more. Each step gets the signal; once it aborts, the work in hand is finished, no more is started, and
 * the loop ends without waiting out its rest.
 */
export async function runWorkerLoop(loop: WorkerLoop, signal: AbortSignal): Promise<void> {
  loop.logger.log('Worker started');
  while (!signal.aborted) {
    await runStep(loop, 'events', () => loop.dispatcher.tick(signal));
    await runStep(loop, 'jobs', () => loop.jobRunner.runDue(signal));
    await rest(signal);
  }
  loop.logger.log('Worker stopped');
}
