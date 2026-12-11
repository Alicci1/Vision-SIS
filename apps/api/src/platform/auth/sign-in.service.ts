import { Injectable } from '@nestjs/common';
import type { RequestContext } from '../db/types';
import { AccountService } from './account.service';
import { normaliseEmail } from './email-key';
import { MembershipService } from './membership.service';
import { PasswordHasher } from './password-hasher';
import { SessionService } from './session.service';
import { SignInThrottleService } from './sign-in-throttle.service';

/** Signs an account in at an institution with its email and password. */
@Injectable()
export class SignInService {
  constructor(
    private readonly accounts: AccountService,
    private readonly throttle: SignInThrottleService,
    private readonly memberships: MembershipService,
    private readonly sessions: SessionService,
    private readonly hasher: PasswordHasher,
  ) {}

  /**
   * Starts a session at the context's institution and returns the token for its cookie. Null when the sign-in is
   * refused, whatever the reason: the caller gives every refusal the same answer.
   */
  async signIn(ctx: RequestContext, email: string, password: string): Promise<string | null> {
    // One key for the account lookup and the throttle, so they never disagree about which email this is.
    const emailKey = normaliseEmail(email);
    // Both lookups run on every attempt, so the work done does not depend on whether the email has an account.
    const found = await this.accounts.passwordCredentials(emailKey);
    const locked = await this.throttle.isLocked(emailKey);
    const credentials = locked ? null : found;
    // Exactly one argon2 check on every path, against a dummy hash when the email has no usable account or is
    // locked, so the time taken does not tell those cases from a wrong password.
    const passwordMatches = await this.hasher.verify(credentials?.passwordHash ?? null, password);
    if (credentials === null || !passwordMatches) {
      // An email without an account counts like a wrong password. While locked, nothing is counted.
      await this.throttle.recordFailure(emailKey);
      return null;
    }
    // A right password where the account is not a member is neither a failure nor a success.
    if (!(await this.memberships.isActiveMember(ctx, credentials.accountId))) {
      return null;
    }
    if (!(await this.throttle.recordSuccess(emailKey))) {
      return null;
    }
    // The counter read with the hash just checked: if the password changed since, this session is already stale.
    return this.sessions.start(ctx.institutionId, credentials.accountId, credentials.sessionEpoch);
  }
}
