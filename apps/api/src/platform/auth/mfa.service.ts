import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { accountActor } from '../actor';
import { Clock } from '../clock/clock';
import { Crypto } from '../crypto/crypto.service';
import { SystemDb } from '../db/system-db';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import type { AccountId, SessionId } from '../ids';
import type { AccountSummary } from './account.service';
import { base32Decode, base32Encode } from './base32';
import { normaliseEmail } from './email-key';
import { SignInThrottleService, type AttemptOutcome } from './sign-in-throttle.service';
import type { SignedIn } from './signed-in';
import { newTotpSecret, otpauthUrl } from './totp';
import { TotpChecker } from './totp-checker';

/** What starting an enrolment shows the person, once: the new secret, for their authenticator app. */
export interface MfaEnrolment {
  /** The secret in base32 (RFC 4648, no padding). */
  readonly secret: string;
  readonly otpauthUrl: string;
}

/**
 * Multi-factor sign-in with time-based one-time codes. The secret is stored as Crypto.encryptGlobal of its base32
 * text, exactly what the authenticator app holds; the API never returns it after enrolment, and never logs a secret,
 * a code or an otpauth URL. Wrong and reused codes count in the sign-in throttle of the account's email, beside wrong
 * passwords. The database itself refuses to replace a confirmed secret or to move the last accepted step back.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly tenantDb: TenantDb,
    private readonly crypto: Crypto,
    private readonly clock: Clock,
    private readonly throttle: SignInThrottleService,
    private readonly totp: TotpChecker,
  ) {}

  /**
   * Starts an enrolment, or starts it again before it is confirmed, with a new secret that replaces any pending one.
   * Null when the account has confirmed an enrolment: holding the password alone must never replace a second factor.
   * Recorded in the global audit log as the account's own act, with the secret only as changed.
   */
  async enroll(account: AccountSummary): Promise<MfaEnrolment | null> {
    const secret = base32Encode(newTotpSecret());
    const sealed = this.crypto.encryptGlobal(secret);
    // One statement, conditional on the enrolment being unconfirmed, so a confirmation at the same moment wins.
    const updated = await this.systemDb.run(
      (trx) =>
        trx
          .updateTable('platform.account')
          .set({ mfa_secret_enc: sealed })
          .where('id', '=', account.id)
          .where('mfa_enrolled_at', 'is', null)
          .returning('id')
          .executeTakeFirst(),
      { actor: accountActor(account.id) },
    );
    return updated === undefined ? null : { secret, otpauthUrl: otpauthUrl(account.email, secret) };
  }

  /**
   * Checks a code against the account's secret, pending or confirmed. An accepted code confirms a pending enrolment,
   * clears the email's failed sign-ins and marks the session as verified. A wrong or reused code counts as a failed
   * sign-in; while the email is locked no code is checked. False for every refusal, which the caller answers alike.
   *
   * Two steps, in this order, because the account is a global table and the session belongs to one school: first the
   * account takes the code, through SystemDb, then the session is marked, through TenantDb. It fails closed: if the
   * second step fails, or finds the session ended, the code is spent and the session stays unverified, so the person
   * uses the next code. The first step is one attempt in the sign-in throttle, so codes sent at the same moment are
   * checked one at a time, and none once the email is locked.
   */
  async verify(ctx: RequestContext, signedIn: SignedIn, code: string): Promise<boolean> {
    const accountId = signedIn.account.id;
    const now = this.clock.now();
    const taken = await this.throttle.attempt(
      normaliseEmail(signedIn.account.email),
      async (trx) => ({ outcome: await this.takeCode(trx, accountId, code, now) }),
      { actor: accountActor(accountId) },
    );
    // Null while the email is locked.
    return taken?.outcome === 'succeeded' ? this.markVerified(ctx, signedIn.sessionId, now) : false;
  }

  /**
   * The first step, inside the throttle's attempt, a global transaction recorded under the account's actor: reads the
   * secret, checks the code, and on success moves the last accepted step forward, which spends the code, and confirms
   * a pending enrolment. Succeeded for a code taken, failed for a wrong or reused one, and uncounted when there is no
   * secret: no code could have been right, so nothing was guessed.
   */
  private async takeCode(
    trx: Tx,
    accountId: AccountId,
    code: string,
    now: Date,
  ): Promise<AttemptOutcome> {
    const row = await trx
      .selectFrom('platform.account')
      .select('mfa_secret_enc')
      .where('id', '=', accountId)
      .executeTakeFirst();
    const sealed = row?.mfa_secret_enc ?? null;
    if (sealed === null) {
      return 'uncounted';
    }
    // No database work: a global value is opened with a key derived once from the master key.
    const secret = base32Decode(this.crypto.decryptGlobal(sealed));
    const step = this.totp.acceptedStep(secret, code, now);
    if (step === null) {
      return 'failed';
    }
    // Compare-and-set: only a later step than the last accepted one, and only while the secret is the one the code was
    // checked against, so neither a replay nor an enrolment restarted at the same moment slips through.
    const accepted = await trx
      .updateTable('platform.account')
      .set({
        mfa_last_step: String(step),
        mfa_enrolled_at: sql<Date>`coalesce(mfa_enrolled_at, ${now}::timestamptz)`,
      })
      .where('id', '=', accountId)
      .where('mfa_secret_enc', '=', sealed)
      .where((eb) =>
        eb.or([eb('mfa_last_step', 'is', null), eb('mfa_last_step', '<', String(step))]),
      )
      .returning('id')
      .executeTakeFirst();
    return accepted === undefined ? 'failed' : 'succeeded';
  }

  /**
   * The second step, in the request's tenant transaction: marks the session as verified if it has not ended since the
   * guard let the request in. False when it has.
   */
  private async markVerified(
    ctx: RequestContext,
    sessionId: SessionId,
    now: Date,
  ): Promise<boolean> {
    const marked = await this.tenantDb.run(ctx, (trx) =>
      trx
        .updateTable('platform.session')
        .set({ mfa_verified_at: now })
        .where('id', '=', sessionId)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', now)
        .executeTakeFirstOrThrow(),
    );
    return marked.numUpdatedRows === 1n;
  }
}
