/**
 * Lets at most a fixed number of tasks run at once, in this process; the others wait in memory, first come, first
 * served. A place that is let go passes straight to the task that has waited longest, so a newcomer never takes it.
 */
export class FifoGate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly places: number) {
    if (!Number.isInteger(places) || places < 1) {
      throw new Error('A gate needs at least one place');
    }
  }

  /** Runs the task once a place is free, and lets the place go when the task ends, whether it succeeds or throws. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.enter();
    try {
      return await task();
    } finally {
      this.leave();
    }
  }

  private async enter(): Promise<void> {
    if (this.running < this.places) {
      this.running += 1;
      return;
    }
    // The place is handed over by leave, already counted as running.
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
    });
  }

  private leave(): void {
    const next = this.waiting.shift();
    if (next === undefined) {
      this.running -= 1;
    } else {
      next();
    }
  }
}
