import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder, type UpdateObject } from 'kysely';
import type { Actor } from '../actor';
import type { DB } from '../db/generated/db';
import { SystemDb } from '../db/system-db';
import { parseAccountId, type AccountId } from '../ids';
import type { EmailKey } from './email-key';
import { PasswordHasher } from './password-hasher';
import { parseSessionEpoch, type SessionEpoch } from './session-epoch';

/** The statuses an account can have. Only an active account signs in. */
export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const ACTIVE: AccountStatus = 'active';
const DISABLED: AccountStatus = 'disabled';

type AccountChanges = UpdateObject<DB, 'platform.account'>;

/**
 * The account's session counter plus one, computed by the database in the same statement as the change. Typed as the
 * driver gives a bigint back: a decimal string.
 */
function nextEpoch(): RawBuilder<string> {
  return sql<string>`${sql.ref('session_epoch')} + 1`;
}

/**
 * What a password sign-in checks, read together: the account, its stored password hash, and its session counter at
 * that moment, which the session the sign-in starts records.
 */
export interface PasswordCredentials {
  readonly accountId: AccountId;
  readonly passwordHash: string;
  readonly sessionEpoch: SessionEpoch;
}

/** A signed-in account, as the API shows it. */
export interface AccountSummary {
  readonly id: AccountId;
  readonly email: string;
}

/**
 * Global sign-in accounts. They hold credentials only and sit outside row security, so they go through SystemDb.
 * Every change is recorded in the global audit log under the actor the caller names, with the password hash recorded
 * only as changed.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly hasher: PasswordHasher,
  ) {}

  /**
   * The credentials of the active account with this email, compared without regard to case, in one query so the hash,
   * the status and the session counter come from one moment. Null when no account has the email, or it is disabled,
   * or it has no password.
   */
  async passwordCredentials(emailKey: EmailKey): Promise<PasswordCredentials | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'password_hash', 'session_epoch'])
        .where('email', '=', emailKey)
        .where('status', '=', ACTIVE)
        .executeTakeFirst(),
    );
    if (row === undefined || row.password_hash === null) {
      return null;
    }
    return {
      accountId: parseAccountId(row.id),
      passwordHash: row.password_hash,
      sessionEpoch: parseSessionEpoch(row.session_epoch),
    };
  }

  /**
   * The account if it is active and a session that recorded sessionEpoch is still valid: the account's counter has
   * not moved since. Null otherwise, or when the account does not exist.
   */
  async findForSession(
    accountId: AccountId,
    sessionEpoch: SessionEpoch,
  ): Promise<AccountSummary | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'email'])
        .where('id', '=', accountId)
        .where('status', '=', ACTIVE)
        .where('session_epoch', '=', sessionEpoch)
        .executeTakeFirst(),
    );
    return row === undefined ? null : { id: parseAccountId(row.id), email: row.email };
  }

  /**
   * Ends every session the account has, at every school, including one whose sign-in is still in flight. Its
   * password still signs it in again. Throws when the account does not exist.
   */
  async endAllSessions(actor: Actor, accountId: AccountId): Promise<void> {
    await this.update(actor, accountId, { session_epoch: nextEpoch() });
  }

  /**
   * Sets a new password, hashed with argon2id, and ends every session the account has, at every school, in one
   * statement. Throws when the account does not exist.
   */
  async changePassword(actor: Actor, accountId: AccountId, newPassword: string): Promise<void> {
    const passwordHash = await this.hasher.hash(newPassword);
    await this.update(actor, accountId, {
      password_hash: passwordHash,
      session_epoch: nextEpoch(),
    });
  }

  /**
   * Sets the account's status. Disabling it also ends its sessions, so enabling it again does not bring them back.
   * Throws when the account does not exist.
   */
  async setStatus(actor: Actor, accountId: AccountId, status: AccountStatus): Promise<void> {
    await this.update(
      actor,
      accountId,
      status === DISABLED ? { status, session_epoch: nextEpoch() } : { status },
    );
  }

  private async update(actor: Actor, accountId: AccountId, changes: AccountChanges): Promise<void> {
    const result = await this.systemDb.run(
      (trx) =>
        trx
          .updateTable('platform.account')
          .set(changes)
          .where('id', '=', accountId)
          .executeTakeFirstOrThrow(),
      { actor },
    );
    if (result.numUpdatedRows !== 1n) {
      throw new Error('Account not found');
    }
  }
}
