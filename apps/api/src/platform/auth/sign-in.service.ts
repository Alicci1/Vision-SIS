import { Injectable } from '@nestjs/common';
import type { RequestContext } from '../db/types';
import { AccountService, type PasswordCredentials } from './account.service';
import { normaliseEmail } from './email-key';
import { MembershipService } from './membership.service';
import { isMfaRequired } from './mfa-requirement';
import { PasswordHasher } from './password-hasher';
import type { SessionStanding } from './session-standing';
import { SessionService } from './session.service';
import { SignInThrottleService, type CheckedAttempt } from './sign-in-throttle.service';

/** A password checked inside the throttle: the account's credentials when it was right. */
interface PasswordCheck extends CheckedAttempt {
  readonly credentials: PasswordCredentials | null;
}

/** What a right password lets the account in as here, and whether its roles here require a second factor. */
interface Entry {
  readonly standing: SessionStanding;
  readonly rolesRequireMfa: boolean;
}

/** A session started by a password sign-in. */
export interface SignInResult {
  /** The token for the session cookie. */
  readonly token: string;
  /** The session must pass multi-factor sign-in before anything else. */
  readonly mfaRequired: boolean;
}

/**
 * Signs an account in at an institution with its email and password: a member of the institution, or an operator
 * account under a live support grant the institution gave it. Every refusal is the same null.
 */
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
   * Starts a session at the context's institution and returns its cookie's token and whether it must pass multi-factor
   * sign-in. Null when the sign-in is refused, whatever the reason: the caller gives every refusal the same answer.
   */
  async signIn(ctx: RequestContext, email: string, password: string): Promise<SignInResult | null> {
    // One key for the account lookup and the throttle, so they never disagree about which email this is.
    const emailKey = normaliseEmail(email);
    // Both lookups run on every attempt, so the work done does not depend on whether the email has an account.
    const found = await this.accounts.passwordCredentials(emailKey);
    // One attempt in the throttle: attempts with this email are checked one at a time, and none once it is locked.
    const checked = await this.throttle.attempt(emailKey, (): Promise<PasswordCheck> =>
      this.checkPassword(found, password),
    );
    if (checked === null) {
      // Locked: still exactly one argon2 check, against the dummy hash, so the time taken does not tell a locked email
      // from a wrong password. Made after the email's row is let go, so attempts behind this one do not wait for it.
      await this.hasher.verify(null, password);
      return null;
    }
    const { credentials } = checked;
    if (credentials === null) {
      return null;
    }
    // A right password where the account is neither a member nor an operator under a live grant is neither a failure
    // nor a success.
    const entry = await this.entryAt(ctx, credentials);
    if (entry === null) {
      return null;
    }
    const mfaRequired = isMfaRequired({
      rolesRequireMfa: entry.rolesRequireMfa,
      accountEnrolled: credentials.mfaEnrolled,
      underSupportGrant: entry.standing.kind === 'operator',
    });
    // A sign-in that still needs its second factor has not succeeded yet, so its failures stay counted until a code is
    // accepted: otherwise signing in again with the password would clear wrong codes, and codes could be guessed
    // without end. Either way, a lock set by attempts made at the same moment wins.
    const goAhead = mfaRequired
      ? !(await this.throttle.isLocked(emailKey))
      : await this.throttle.recordSuccess(emailKey);
    if (!goAhead) {
      return null;
    }
    // The counter read with the hash just checked: if the password changed since, this session is already stale.
    const token = await this.sessions.start({
      institutionId: ctx.institutionId,
      accountId: credentials.accountId,
      accountEpoch: credentials.sessionEpoch,
      authMethod: 'password',
      mfaVerified: false,
      standing: entry.standing,
    });
    return { token, mfaRequired };
  }

  /**
   * What the account enters the context's institution as: a member when it has an active membership there, otherwise an
   * operator when it is an operator account with a live support grant there. Null for neither.
   */
  private async entryAt(
    ctx: RequestContext,
    credentials: PasswordCredentials,
  ): Promise<Entry | null> {
    const membership = await this.memberships.findActive(ctx, credentials.accountId);
    if (membership !== null) {
      return {
        standing: { kind: 'member', membershipId: membership.id },
        rolesRequireMfa: membership.rolesRequireMfa,
      };
    }
    if (!credentials.isOperator) {
      return null;
    }
    const grant = await this.memberships.findLiveGrant(ctx, credentials.accountId);
    return grant === null
      ? null
      : { standing: { kind: 'operator', grant }, rolesRequireMfa: false };
  }

  /**
   * Exactly one argon2 check, against a dummy hash when the email has no usable account, so the time taken does not
   * tell that case from a wrong password. A wrong password, or an email without an account, is a failure. A right one
   * is left uncounted here: whether the sign-in has succeeded depends on the membership, read after.
   */
  private async checkPassword(
    found: PasswordCredentials | null,
    password: string,
  ): Promise<PasswordCheck> {
    const matches = await this.hasher.verify(found?.passwordHash ?? null, password);
    return found !== null && matches
      ? { outcome: 'uncounted', credentials: found }
      : { outcome: 'failed', credentials: null };
  }
}
