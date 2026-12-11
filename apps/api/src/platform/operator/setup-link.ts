import {
  hashPasswordSetupToken,
  newPasswordSetupToken,
  PASSWORD_SETUP_LIFETIME_MS,
} from '../auth/password-setup-token';
import type { Tx } from '../db/types';

/** A new one-time password setup token: the token itself, printed once in a link, and what the table keeps of it. */
export interface SetupToken {
  readonly token: string;
  readonly tokenHash: Buffer;
  /** By the command's clock. The token works for 24 hours from then. */
  readonly createdAt: Date;
}

/** A new random setup token, made at now. */
export function newSetupToken(now: Date): SetupToken {
  const token = newPasswordSetupToken();
  return { token, tokenHash: hashPasswordSetupToken(token), createdAt: now };
}

/**
 * Gives the account the setup token as its one live link: first ends every token of the account still unused, marking
 * it used at the new one's creation, then stores the new one's hash, valid for 24 hours. Rows are never deleted. Runs in
 * the caller's transaction, as the table's owner (the app role cannot add a token), recorded under the caller's actor.
 */
export async function replaceSetupTokens(
  trx: Tx,
  accountId: string,
  setup: SetupToken,
): Promise<void> {
  await trx
    .updateTable('platform.password_setup')
    .set({ used_at: setup.createdAt })
    .where('account_id', '=', accountId)
    .where('used_at', 'is', null)
    .execute();
  await trx
    .insertInto('platform.password_setup')
    .values({
      account_id: accountId,
      token_hash: setup.tokenHash,
      created_at: setup.createdAt,
      expires_at: new Date(setup.createdAt.getTime() + PASSWORD_SETUP_LIFETIME_MS),
    })
    .execute();
}
