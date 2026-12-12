import type { Clock } from '../clock/clock';

/**
 * When each piece of the worker's periodic upkeep is due, by the app's clock: until a run of it is recorded, then once
 * every interval after the last recorded run. Only a run that succeeded is recorded, so one that failed (the database
 * not up yet, say) is tried again on the next tick rather than an interval later. In memory: a restarted worker runs
 * each piece again at once.
 */
export class Schedule {
  readonly #lastRuns = new Map<string, number>();

  constructor(private readonly clock: Clock) {}

  /** True when the named work has no recorded run, or its last one is everyMs or more ago. */
  isDue(name: string, everyMs: number): boolean {
    const lastRun = this.#lastRuns.get(name);
    return lastRun === undefined || this.clock.now().getTime() - lastRun >= everyMs;
  }

  /** Records a run of the named work that succeeded, now. */
  recordRun(name: string): void {
    this.#lastRuns.set(name, this.clock.now().getTime());
  }
}
