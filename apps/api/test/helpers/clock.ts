import { Clock } from '../../src/platform/clock/clock';

/** A fixed moment the test clocks start at, so runs do not depend on the real date. */
export const TEST_START = new Date('2026-12-10T09:00:00.000Z');

/** A clock that stands still until a test moves it forward. */
export class TestClock extends Clock {
  private current: number;

  constructor(start: Date = TEST_START) {
    super();
    this.current = start.getTime();
  }

  override now(): Date {
    return new Date(this.current);
  }

  /** Moves the clock forward by the given number of milliseconds. */
  advance(milliseconds: number): void {
    this.current += milliseconds;
  }
}

/**
 * A clock that follows the system clock, for tests against a server that keeps real time, such as an S3 store checking
 * a presigned URL's lifetime. A test can still move it forward.
 */
export class RealTimeClock extends TestClock {
  private offset = 0;

  override now(): Date {
    return new Date(Date.now() + this.offset);
  }

  override advance(milliseconds: number): void {
    this.offset += milliseconds;
  }
}
