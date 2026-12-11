import { PasswordHasher } from '../../src/platform/auth/password-hasher';

/**
 * The real password hasher, counting its password checks, with a hook into the next check. Not a mock: every call goes
 * through to argon2, so tests can show that every sign-in attempt costs exactly one check.
 */
export class CountingPasswordHasher extends PasswordHasher {
  private checks = 0;
  private duringCheck: (() => Promise<void>) | null = null;

  constructor(private readonly real: PasswordHasher) {
    super();
  }

  /** How many password checks have run so far. */
  get verifications(): number {
    return this.checks;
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
    const matches = await this.real.verify(storedHash, password);
    const action = this.duringCheck;
    this.duringCheck = null;
    if (action !== null) {
      await action();
    }
    return matches;
  }
}
