import { PasswordHasher } from '../../src/platform/auth/password-hasher';

/**
 * The real password hasher, counting its password checks, with a hook into the next check. Not a mock: every call goes
 * through to argon2, so tests can show that every sign-in attempt costs exactly one check.
 */
export class CountingPasswordHasher extends PasswordHasher {
  private checks = 0;
  private storedChecks = 0;
  private running = 0;
  private mostRunning = 0;
  private duringCheck: (() => Promise<void>) | null = null;

  constructor(private readonly real: PasswordHasher) {
    super();
  }

  /** How many password checks have run so far. */
  get verifications(): number {
    return this.checks;
  }

  /** How many of those checked a password against a stored hash, not against the dummy hash. */
  get storedHashChecks(): number {
    return this.storedChecks;
  }

  /** The most password checks under way at the same moment, from a call to its answer, since the last reset. */
  get mostChecksAtOnce(): number {
    return this.mostRunning;
  }

  /** Starts measuring mostChecksAtOnce again from the checks under way now. */
  resetMostChecksAtOnce(): void {
    this.mostRunning = this.running;
  }

  /**
   * Runs the action once, inside the next password check: after argon2 has its result and before the check returns.
   * A sign-in has then read the account but not yet started its session, so the action lands in between.
   */
  duringNextCheck(action: () => Promise<void>): void {
    this.duringCheck = action;
  }

  override async hash(password: string): Promise<string> {
    return this.real.hash(password);
  }

  override async verify(storedHash: string | null, password: string): Promise<boolean> {
    this.checks += 1;
    if (storedHash !== null) {
      this.storedChecks += 1;
    }
    this.running += 1;
    this.mostRunning = Math.max(this.mostRunning, this.running);
    try {
      const matches = await this.real.verify(storedHash, password);
      const action = this.duringCheck;
      this.duringCheck = null;
      if (action !== null) {
        await action();
      }
      return matches;
    } finally {
      this.running -= 1;
    }
  }
}
