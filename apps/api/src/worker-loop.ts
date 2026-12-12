import { setTimeout as sleep } from 'node:timers/promises';
import type { LoggerService } from '@nestjs/common';
import { failureCodeOf } from './platform/background/retry';
import type { Schedule } from './platform/background/schedule';
import type { Dispatcher } from './platform/events/dispatcher';
import type { JobRunner } from './platform/jobs/job-runner';

/** How long the worker rests between two rounds of work. */
export const WORKER_TICK_MS = 1_000;

/** Upkeep the loop runs on a schedule rather than when something falls due. */
export interface ScheduledStep {
  readonly name: string;
  readonly everyMs: number;
  readonly run: () => Promise<unknown>;
}

/** What the loop runs every tick, and where it logs. */
export interface WorkerLoop {
  readonly dispatcher: Pick<Dispatcher, 'tick'>;
  readonly jobRunner: Pick<JobRunner, 'runDue'>;
  readonly logger: LoggerService;
  /** Upkeep, and the schedule that says when each step of it is due. None when absent. */
  readonly upkeep?: { readonly schedule: Schedule; readonly steps: readonly ScheduledStep[] };
}

/** Runs one round of one kind of work. A failure is logged by its code alone, and the loop carries on. */
async function runStep(
  loop: WorkerLoop,
  name: string,
  work: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error: unknown) {
    loop.logger.error(`Worker step ${name} failed: ${failureCodeOf(error)}`);
    return false;
  }
}

/** Runs the upkeep that is due, unless the signal has aborted, recording each run that succeeded. */
async function runUpkeep(loop: WorkerLoop, signal: AbortSignal): Promise<void> {
  const upkeep = loop.upkeep;
  if (upkeep === undefined) {
    return;
  }
  for (const step of upkeep.steps) {
    if (signal.aborted) {
      return;
    }
    if (
      upkeep.schedule.isDue(step.name, step.everyMs) &&
      (await runStep(loop, step.name, step.run))
    ) {
      upkeep.schedule.recordRun(step.name);
    }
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
 * Every tick: delivers due events, runs due jobs, then runs the upkeep that is due, one piece of work at a time, since a
 * handler may hold one connection and open one more. Each step gets the signal; once it aborts, the work in hand is
 * finished, no more is started, and the loop ends without waiting out its rest.
 */
export async function runWorkerLoop(loop: WorkerLoop, signal: AbortSignal): Promise<void> {
  loop.logger.log('Worker started');
  while (!signal.aborted) {
    await runStep(loop, 'events', () => loop.dispatcher.tick(signal));
    await runStep(loop, 'jobs', () => loop.jobRunner.runDue(signal));
    await runUpkeep(loop, signal);
    await rest(signal);
  }
  loop.logger.log('Worker stopped');
}
