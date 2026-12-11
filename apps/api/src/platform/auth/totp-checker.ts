import { Injectable } from '@nestjs/common';
import { acceptedStep } from './totp';

/**
 * Checks one-time codes against a secret. A provider of its own, like PasswordHasher, so that a test can count the
 * codes that are really checked.
 */
@Injectable()
export class TotpChecker {
  /** The time step of the code when it is right for now or one step either side; null otherwise. */
  acceptedStep(secret: Buffer, code: string, now: Date): number | null {
    return acceptedStep(secret, code, now);
  }
}
