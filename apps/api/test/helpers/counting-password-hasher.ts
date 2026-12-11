import { PasswordHasher } from '../../src/platform/auth/password-hasher';

/**
 * The real password hasher, counting its password checks. Not a mock: every call goes through to argon2, so tests
 * can show that every sign-in attempt costs exactly one check.
 */
export class CountingPasswordHasher extends PasswordHasher {
  private checks = 0;

  constructor(private readonly real: PasswordHasher) {
    super();
  }

  /** How many password checks have run so far. */
  get verifications(): number {
    return this.checks;
  }

  override async hash(password: string): Promise<string> {
    return this.real.hash(password);
  }

  override async verify(storedHash: string | null, password: string): Promise<boolean> {
    this.checks += 1;
    return this.real.verify(storedHash, password);
  }
}
