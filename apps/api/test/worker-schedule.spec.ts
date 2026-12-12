import { describe, expect, it } from 'vitest';
import { SIGN_IN_THROTTLE_CLEANUP_EVERY_MS } from '../src/platform/auth/sign-in-throttle-cleanup';
import { Schedule } from '../src/platform/background/schedule';
import { TestClock } from './helpers/clock';

const HOUR_MS = 60 * 60_000;

describe('Schedule', () => {
  it('is due until a run is recorded, then again once the interval has passed since that run', () => {
    const clock = new TestClock();
    const schedule = new Schedule(clock);
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(true);
    // Not recorded (the run failed, say): still due.
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(true);
    schedule.recordRun('cleanup');
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(false);
    clock.advance(HOUR_MS - 1);
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(false);
    clock.advance(1);
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(true);
    schedule.recordRun('cleanup');
    expect(schedule.isDue('cleanup', HOUR_MS)).toBe(false);
  });

  it('keeps each piece of work apart', () => {
    const schedule = new Schedule(new TestClock());
    schedule.recordRun('first');
    expect(schedule.isDue('first', HOUR_MS)).toBe(false);
    expect(schedule.isDue('second', HOUR_MS)).toBe(true);
  });

  it('runs the sign-in throttle cleanup every hour', () => {
    expect(SIGN_IN_THROTTLE_CLEANUP_EVERY_MS).toBe(HOUR_MS);
  });
});
