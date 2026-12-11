import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import type { Actor } from '../actor';
import { SystemDb } from '../db/system-db';
import { parseAccountId, type AccountId } from '../ids';
import { AccountNotFoundError, PasswordPolicyError } from './account-errors';
import type { EmailKey } from './email-key';
import { PasswordHasher } from './password-hasher';
import { passwordPolicyFailure } from './password-policy';
import { parseSessionEpoch, type SessionEpoch } from './session-epoch';

/** The statuses an account can have. Only an active account signs in. */
export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** The account status that lets an account sign in. */
export const ACTIVE_ACCOUNT: AccountStatus = 'active';

// The SQLSTATE no_data_found, which the app_api account functions raise for an account that does not exist.
const NO_DATA_FOUND = 'P0002';
const noDataFoundSchema = z.object({ code: z.literal(NO_DATA_FOUND) });

/**
 * What a password sign-in checks, read together: the account, its stored password hash, its session counter at that
 * moment, which the session the sign-in starts records, whether it has confirmed a multi-factor enrolment, and whether
 * it is an operator account, which a support grant may let into a school it is not a member of.
 */
export interface PasswordCredentials {
  readonly accountId: AccountId;
  readonly passwordHash: string;
  readonly sessionEpoch: SessionEpoch;
  readonly mfaEnrolled: boolean;
  readonly isOperator: boolean;
}

/** An active account found for a sign-in, and its session counter at that moment, which the session records. */
export interface AccountForSignIn {
  readonly accountId: AccountId;
  readonly sessionEpoch: SessionEpoch;
}

/** A signed-in account, as the API shows it. */
export interface AccountSummary {
  readonly id: AccountId;
  readonly email: string;
}

/** The account of a valid session, whether it has confirmed a multi-factor enrolment, and whether it is an operator. */
export interface SessionAccount {
  readonly summary: AccountSummary;
  readonly mfaEnrolled: boolean;
  readonly isOperator: boolean;
}

/**
 * Global sign-in accounts. They hold credentials only and sit outside row security, so they go through SystemDb.
 * Every change here is one call to a database function in the app_api schema, because the app role may not write the
 * session counter or the password hash itself. Each is recorded in the global audit log under the actor the caller
 * names, with the password hash recorded only as changed. The multi-factor columns are written by MfaService.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly hasher: PasswordHasher,
  ) {}

  /**
   * The credentials of the active account with this email, compared without regard to case, in one query so the hash,
   * the status, the session counter and the enrolment come from one moment. Null when no account has the email, or it
   * is disabled, or it has no password.
   */
  async passwordCredentials(emailKey: EmailKey): Promise<PasswordCredentials | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'password_hash', 'session_epoch', 'mfa_enrolled_at', 'is_operator'])
        .where('email', '=', emailKey)
        .where('status', '=', ACTIVE_ACCOUNT)
        .executeTakeFirst(),
    );
    if (row === undefined || row.password_hash === null) {
      return null;
    }
    return {
      accountId: parseAccountId(row.id),
      passwordHash: row.password_hash,
      sessionEpoch: parseSessionEpoch(row.session_epoch),
      mfaEnrolled: row.mfa_enrolled_at !== null,
      isOperator: row.is_operator,
    };
  }

  /**
   * The active account with this email, compared without regard to case, and its session counter, read in one query
   * for a sign-in that did not check a password, such as single sign-on. Null when no active account has the email.
   */
  async findActiveByEmail(emailKey: EmailKey): Promise<AccountForSignIn | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'session_epoch'])
        .where('email', '=', emailKey)
        .where('status', '=', ACTIVE_ACCOUNT)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : { accountId: parseAccountId(row.id), sessionEpoch: parseSessionEpoch(row.session_epoch) };
  }

  /**
   * The account if it is active and a session that recorded sessionEpoch is still valid: the account's counter has
   * not moved since. Null otherwise, or when the account does not exist.
   */
  async findForSession(
    accountId: AccountId,
    sessionEpoch: SessionEpoch,
  ): Promise<SessionAccount | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'email', 'mfa_enrolled_at', 'is_operator'])
        .where('id', '=', accountId)
        .where('status', '=', ACTIVE_ACCOUNT)
        .where('session_epoch', '=', sessionEpoch)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : {
          summary: { id: parseAccountId(row.id), email: row.email },
          mfaEnrolled: row.mfa_enrolled_at !== null,
          isOperator: row.is_operator,
        };
  }

  /**
   * Ends every session the account has, at every school, including one whose sign-in is still in flight. Its
   * password still signs it in again. Throws AccountNotFoundError when the account does not exist.
   */
  async endAllSessions(actor: Actor, accountId: AccountId): Promise<void> {
    await this.change(actor, sql`select app_api.end_account_sessions(${accountId})`);
  }

  /**
   * Sets a new password, hashed with argon2id, and ends every session the account has, at every school, in one
   * statement. Throws PasswordPolicyError when the password breaks the policy (see passwordPolicyFailure), before any
   * hashing, and AccountNotFoundError when the account does not exist.
   */
  async changePassword(actor: Actor, accountId: AccountId, newPassword: string): Promise<void> {
    const account = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select('email')
        .where('id', '=', accountId)
        .executeTakeFirst(),
    );
    if (account === undefined) {
      throw new AccountNotFoundError();
    }
    const failure = passwordPolicyFailure(newPassword, account.email);
    if (failure !== null) {
      throw new PasswordPolicyError(failure);
    }
    const passwordHash = await this.hasher.hash(newPassword);
    await this.change(
      actor,
      sql`select app_api.change_account_password(${accountId}, ${passwordHash})`,
    );
  }

  /**
   * Sets the account's status. Disabling it also ends its sessions, in the same statement, so enabling it again does
   * not bring them back. Throws AccountNotFoundError when the account does not exist.
   */
  async setStatus(actor: Actor, accountId: AccountId, status: AccountStatus): Promise<void> {
    await this.change(actor, sql`select app_api.set_account_status(${accountId}, ${status})`);
  }

  /** Runs one app_api account function under the actor, as a write SystemDb records. */
  private async change(actor: Actor, call: RawBuilder<unknown>): Promise<void> {
    try {
      await this.systemDb.run(
        async (trx) => {
          await call.execute(trx);
        },
        { actor },
      );
    } catch (error: unknown) {
      if (noDataFoundSchema.safeParse(error).success) {
        throw new AccountNotFoundError({ cause: error });
      }
      throw error;
    }
  }
}
