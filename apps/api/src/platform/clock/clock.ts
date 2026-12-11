/**
 * The current time. Every decision that depends on it (session expiry, sign-in lockout) asks this provider rather
 * than the system, so tests can move time forward.
 */
export abstract class Clock {
  /** The current moment. */
  abstract now(): Date;
}

/** The system clock. */
export class SystemClock extends Clock {
  override now(): Date {
    return new Date();
  }
}
