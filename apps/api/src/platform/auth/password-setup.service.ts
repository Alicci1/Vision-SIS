import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { accountActor } from '../actor';
import { Clock } from '../clock/clock';
import { SystemDb } from '../db/system-db';
import { parseAccountId, type AccountId } from '../ids';
import { PasswordHasher } from './password-hasher';
import { passwordPolicyFailure, type PasswordPolicyFailure } from './password-policy';
import { hashPasswordSetupToken } from './password-setup-token';

/** What a password setup came to. Every token that does not work is the same invalid. */
export type PasswordSetupOutcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'refused'; readonly failure: PasswordPolicyFailure };

/** A setup token that still works, and the account it sets the password of. */
interface PendingSetup {
  readonly id: string;
  readonly accountId: AccountId;
  readonly email: string;
}

/**
 * Thrown inside the setup's transaction when its token was not among the tokens it marked used, so the marks roll back.
 * Never leaves this module.
 */
class TokenNoLongerPending extends Error {}

/**
 * One-time password setup with a token from a setup link. The token and the account are global, so everything here
 * goes through SystemDb, whatever school's address the request came to. The table holds only the token's SHA-256.
 */
@Injectable()
export class PasswordSetupService {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly hasher: PasswordHasher,
    private readonly clock: Clock,
  ) {}

  /**
   * Sets the account's password with the token, if the token is known, unused and not at its end by the app's clock,
   * the account still has no password, and the password follows the policy. The token is checked first: a token that
   * does not work is invalid whatever password comes with it, and only a working token reaches the policy, so the
   * policy's answer never tells anything about a link that does not work. A refused password leaves the token unused.
   * On success, in one transaction recorded as the account's own act: every token of the account still unused is marked
   * used, this one with them, and the password is set through app_api.change_account_password, which ends every session
   * the account has. No session is started.
   */
  async setUp(token: string, password: string): Promise<PasswordSetupOutcome> {
    const now = this.clock.now();
    const pending = await this.findPending(token, now);
    if (pending === null) {
      return { kind: 'invalid' };
    }
    const failure = passwordPolicyFailure(password, pending.email);
    if (failure !== null) {
      return { kind: 'refused', failure };
    }
    // Hashed before the transaction opens, so no transaction waits on argon2.
    const passwordHash = await this.hasher.hash(password);
    try {
      await this.systemDb.run(
        async (trx) => {
          // Compare-and-set over all the account's unused tokens at once, and only while the account has no password: a
          // link never replaces a password, whenever it was issued. Of two uses at the same moment, of one token or of
          // two, the first marks every unused token and the other finds none left to mark.
          const marked = await trx
            .updateTable('platform.password_setup')
            .set({ used_at: now })
            .where('account_id', '=', pending.accountId)
            .where('used_at', 'is', null)
            .where((eb) =>
              eb.exists(
                eb
                  .selectFrom('platform.account as a')
                  .select('a.id')
                  .where('a.id', '=', pending.accountId)
                  .where('a.password_hash', 'is', null),
              ),
            )
            .returning(['id', 'expires_at'])
            .execute();
          if (!marked.some((row) => row.id === pending.id && row.expires_at > now)) {
            throw new TokenNoLongerPending();
          }
          await sql`select app_api.change_account_password(${pending.accountId}, ${passwordHash})`.execute(
            trx,
          );
        },
        { actor: accountActor(pending.accountId) },
      );
    } catch (error: unknown) {
      if (error instanceof TokenNoLongerPending) {
        return { kind: 'invalid' };
      }
      throw error;
    }
    return { kind: 'done' };
  }

  /**
   * The unused, unexpired setup with the token's hash, of an account that still has no password, and the account's
   * email. Null otherwise. A read without locks: the compare-and-set in setUp checks the same again, race-safe.
   */
  private async findPending(token: string, now: Date): Promise<PendingSetup | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.password_setup as ps')
        .innerJoin('platform.account as a', 'a.id', 'ps.account_id')
        .select(['ps.id', 'ps.account_id', 'a.email'])
        .where('ps.token_hash', '=', hashPasswordSetupToken(token))
        .where('ps.used_at', 'is', null)
        .where('ps.expires_at', '>', now)
        .where('a.password_hash', 'is', null)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : { id: row.id, accountId: parseAccountId(row.account_id), email: row.email };
  }
}
