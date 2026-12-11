// The gate in front of the sign-in throttle: a fixed number of places, the rest waiting in memory, first come, first
// served, and a place let go however its task ends.
import { describe, expect, it } from 'vitest';
import { FifoGate } from '../src/platform/auth/fifo-gate';

const PLACES = 2;
const TASKS = 5;

/** A task that runs until the test ends it, writing its name to the log when it starts. */
interface HeldTask {
  readonly started: Promise<void>;
  finish(): void;
  fail(): void;
  run(): Promise<string>;
}

function heldTask(name: string, log: string[]): HeldTask {
  let markStarted: () => void = () => undefined;
  let decide: (failed: boolean) => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const failed = new Promise<boolean>((resolve) => {
    decide = resolve;
  });
  return {
    started,
    finish: () => {
      decide(false);
    },
    fail: () => {
      decide(true);
    },
    run: async () => {
      log.push(name);
      markStarted();
      if (await failed) {
        throw new Error(`${name} failed`);
      }
      return name;
    },
  };
}

/** Lets every callback already due run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe('FifoGate', () => {
  it('runs no more tasks at once than it has places, and the waiting ones in the order they came', async () => {
    const gate = new FifoGate(PLACES);
    const log: string[] = [];
    const tasks = Array.from({ length: TASKS }, (_, i) => heldTask(`task ${String(i)}`, log));
    const results = tasks.map((task) => gate.run(() => task.run()));
    await settle();
    expect(log).toEqual(['task 0', 'task 1']);
    tasks[1]?.finish();
    await settle();
    expect(log).toEqual(['task 0', 'task 1', 'task 2']);
    tasks[0]?.finish();
    await settle();
    expect(log).toEqual(['task 0', 'task 1', 'task 2', 'task 3']);
    for (const task of tasks) {
      task.finish();
    }
    expect(await Promise.all(results)).toEqual(tasks.map((_, i) => `task ${String(i)}`));
  });

  it('lets the place go when a task fails', async () => {
    const gate = new FifoGate(1);
    const log: string[] = [];
    const failing = heldTask('failing', log);
    const next = heldTask('next', log);
    const failed = gate.run(() => failing.run());
    const after = gate.run(() => next.run());
    await failing.started;
    await settle();
    expect(log).toEqual(['failing']);
    failing.fail();
    await expect(failed).rejects.toThrow('failing failed');
    await next.started;
    next.finish();
    expect(await after).toBe('next');
  });

  it('refuses a gate without a place', () => {
    expect(() => new FifoGate(0)).toThrow('A gate needs at least one place');
  });
});
