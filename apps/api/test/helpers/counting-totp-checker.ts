import { TotpChecker } from '../../src/platform/auth/totp-checker';

/**
 * The real code checker, counting the codes it checks. Not a mock: every call goes through to the real check, so tests
 * can show how many guessed codes were really checked.
 */
export class CountingTotpChecker extends TotpChecker {
  private checks = 0;

  /** How many codes have been checked so far. */
  get codeChecks(): number {
    return this.checks;
  }

  override acceptedStep(secret: Buffer, code: string, now: Date): number | null {
    this.checks += 1;
    return super.acceptedStep(secret, code, now);
  }
}
