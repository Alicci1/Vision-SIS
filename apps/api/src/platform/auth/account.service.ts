import { Injectable } from '@nestjs/common';
import { SystemDb } from '../db/system-db';
import { parseAccountId, type AccountId } from '../ids';
import type { EmailKey } from './email-key';

/** The statuses an account can have. Only an active account signs in. */
export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const ACTIVE: AccountStatus = 'active';

/** What a password sign-in checks: the account and its stored password hash. */
export interface PasswordCredentials {
  readonly accountId: AccountId;
  readonly passwordHash: string;
}

/** A signed-in account, as the API shows it. */
export interface AccountSummary {
  readonly id: AccountId;
  readonly email: string;
}

/** Global sign-in accounts. They hold credentials only and sit outside row security, so they go through SystemDb. */
@Injectable()
export class AccountService {
  constructor(private readonly systemDb: SystemDb) {}

  /**
   * The credentials of the active account with this email, compared without regard to case. Null when no account
   * has the email, or it is disabled, or it has no password.
   */
  async passwordCredentials(emailKey: EmailKey): Promise<PasswordCredentials | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'password_hash'])
        .where('email', '=', emailKey)
        .where('status', '=', ACTIVE)
        .executeTakeFirst(),
    );
    if (row === undefined || row.password_hash === null) {
      return null;
    }
    return { accountId: parseAccountId(row.id), passwordHash: row.password_hash };
  }

  /** The account if it is active. Null when it is disabled or does not exist. */
  async findActive(accountId: AccountId): Promise<AccountSummary | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'email'])
        .where('id', '=', accountId)
        .where('status', '=', ACTIVE)
        .executeTakeFirst(),
    );
    return row === undefined ? null : { id: parseAccountId(row.id), email: row.email };
  }
}
