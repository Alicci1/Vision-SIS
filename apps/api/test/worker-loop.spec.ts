// The worker's loop, with its steps stood in for: every tick it runs the dispatcher, then the job runner, each with the
// stop signal; a step that fails is logged by its code alone and the loop carries on; a stop while resting ends the
// loop at once. Scheduled upkeep runs at start, then once per interval after a run that succeeded. The real worker over
// the database: worker.int.spec.ts.
import { describe, expect, it } from 'vitest';
import { Schedule } from '../src/platform/background/schedule';
import type { DispatchSummary } from '../src/platform/events/dispatcher';
import type { JobRunSummary } from '../src/platform/jobs/job-runner';
import { runWorkerLoop, WORKER_TICK_MS, type WorkerLoop } from '../src/worker-loop';
import { CollectingLogger } from './helpers/app';
import { PlannedFailure } from './helpers/background';
import { TestClock } from './helpers/clock';

const NOTHING_DISPATCHED: DispatchSummary = {
  delivered: 0,
  alreadyDelivered: 0,
  failed: 0,
  busy: 0,
};
const NOTHING_RUN: JobRunSummary = { done: 0, failed: 0 };
const POLL_MS = 5;
// Far below one tick: the time a stop may take while the loop rests.
const PROMPT_STOP_MS = 200;
const HOUR_MS = 60 * 60_000;
// Upkeep tests wait for several real ticks of the loop.
const SEVERAL_TICKS_MS = 10 * WORKER_TICK_MS;

/** Waits until the condition holds, checking every few milliseconds, for at most a few ticks. */
async function until(condition: () => boolean): Promise<void> {
  for (let waited = 0; !condition() && waited < 5 * WORKER_TICK_MS; waited += POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  expect(condition()).toBe(true);
}

/** A loop whose steps count their calls, record the signal they were given, and may fail on cue. */
function standIns(): {
  loop: WorkerLoop;
  logger: CollectingLogger;
  ticks: () => number;
  runs: () => number;
  signals: (AbortSignal | undefined)[];
  failNextTick: () => void;
} {
  const logger = new CollectingLogger();
  const signals: (AbortSignal | undefined)[] = [];
  let ticks = 0;
  let runs = 0;
  let failing = false;
  return {
    logger,
    signals,
    ticks: () => ticks,
    runs: () => runs,
    failNextTick: (): void => {
      failing = true;
    },
    loop: {
      logger,
      dispatcher: {
        tick: async (signal?: AbortSignal): Promise<DispatchSummary> => {
          ticks += 1;
          signals.push(signal);
          await Promise.resolve();
          if (failing) {
            failing = false;
            throw new PlannedFailure('a message that must not be logged');
          }
          return NOTHING_DISPATCHED;
        },
      },
      jobRunner: {
        runDue: async (signal?: AbortSignal): Promise<JobRunSummary> => {
          runs += 1;
          signals.push(signal);
          await Promise.resolve();
          return NOTHING_RUN;
        },
      },
    },
  };
}

describe('the worker loop', () => {
  it('carries on after a failed step, logging only its code', async () => {
    const stand = standIns();
    stand.failNextTick();
    const stop = new AbortController();
    const running = runWorkerLoop(stand.loop, stop.signal);
    await until(() => stand.ticks() >= 2);
    stop.abort();
    await running;
    // The jobs step of the round whose events step failed still ran, and the next round came.
    expect(stand.runs()).toBeGreaterThanOrEqual(2);
    const errors = stand.logger.textAt('error');
    expect(errors).toContain('Worker step events failed: planned_failure');
    expect(stand.logger.allText()).not.toContain('a message that must not be logged');
  });

  it('gives every step the stop signal', async () => {
    const stand = standIns();
    const stop = new AbortController();
    const running = runWorkerLoop(stand.loop, stop.signal);
    await until(() => stand.runs() >= 1);
    stop.abort();
    await running;
    expect(stand.signals.length).toBeGreaterThanOrEqual(2);
    expect(stand.signals.every((signal) => signal === stop.signal)).toBe(true);
  });

  it('stops at once when told to while resting, without waiting for the next tick', async () => {
    const stand = standIns();
    const stop = new AbortController();
    const running = runWorkerLoop(stand.loop, stop.signal);
    await until(() => stand.runs() >= 1);
    const asked = Date.now();
    stop.abort();
    await running;
    expect(Date.now() - asked).toBeLessThan(PROMPT_STOP_MS);
    expect(stand.ticks()).toBe(1);
  });

  it(
    'runs scheduled upkeep at start, then not again within its interval',
    async () => {
      const stand = standIns();
      const clock = new TestClock();
      let upkeepRuns = 0;
      const stop = new AbortController();
      const running = runWorkerLoop(
        {
          ...stand.loop,
          upkeep: {
            schedule: new Schedule(clock),
            steps: [
              {
                name: 'upkeep',
                everyMs: HOUR_MS,
                run: async (): Promise<void> => {
                  upkeepRuns += 1;
                  await Promise.resolve();
                },
              },
            ],
          },
        },
        stop.signal,
      );
      await until(() => stand.ticks() >= 2);
      expect(upkeepRuns).toBe(1);
      clock.advance(HOUR_MS);
      await until(() => upkeepRuns >= 2);
      stop.abort();
      await running;
      expect(upkeepRuns).toBe(2);
    },
    SEVERAL_TICKS_MS,
  );

  it(
    'runs upkeep that failed again on the next tick, not an interval later, logging only its code',
    async () => {
      const stand = standIns();
      let upkeepRuns = 0;
      const stop = new AbortController();
      const running = runWorkerLoop(
        {
          ...stand.loop,
          upkeep: {
            schedule: new Schedule(new TestClock()),
            steps: [
              {
                name: 'flaky-upkeep',
                everyMs: HOUR_MS,
                run: async (): Promise<void> => {
                  upkeepRuns += 1;
                  await Promise.resolve();
                  if (upkeepRuns === 1) {
                    throw new PlannedFailure('a message that must not be logged');
                  }
                },
              },
            ],
          },
        },
        stop.signal,
      );
      await until(() => upkeepRuns >= 2);
      await until(() => stand.ticks() >= 3);
      stop.abort();
      await running;
      expect(upkeepRuns).toBe(2);
      expect(stand.logger.textAt('error')).toContain(
        'Worker step flaky-upkeep failed: planned_failure',
      );
      expect(stand.logger.allText()).not.toContain('a message that must not be logged');
    },
    SEVERAL_TICKS_MS,
  );
});
