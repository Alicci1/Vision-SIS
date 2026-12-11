import { Injectable } from '@nestjs/common';
import { accountActor } from '../actor';
import { Clock } from '../clock/clock';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import {
  parseAccountId,
  parseSessionId,
  type AccountId,
  type InstitutionId,
  type SessionId,
} from '../ids';
import { ACTIVE_MEMBERSHIP } from './membership.service';
import { SESSION_LIFETIME_MS } from './session-cookie';
import { parseSessionEpoch, type SessionEpoch } from './session-epoch';
import { hashSessionToken, newSessionToken } from './session-token';

/** A session that is still valid, the account it signs in, and the account's session counter when it began. */
export interface ActiveSession {
  readonly id: SessionId;
  readonly accountId: AccountId;
  /** Compared with the account's counter now: if that has moved, the account's sessions were ended since. */
  readonly accountEpoch: SessionEpoch;
  /** The session has passed multi-factor sign-in. */
  readonly mfaVerified: boolean;
  /** The account's membership at the session's school requires multi-factor sign-in, as it stands now. */
  readonly membershipRequiresMfa: boolean;
}

/**
 * Sign-in sessions. A session is an institution-owned row, read and written only inside its institution's
 * transaction, so a session from another school is invisible to the database query as well as refused here.
 * The row holds the SHA-256 of the cookie's token, never the token.
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
  ) {}

  /**
   * Starts a 12-hour session for the account at the institution, recorded as the account's own act, and returns
   * the cookie's token. accountEpoch is the account's session counter as read with the password hash that was
   * checked, so a change that ended the account's sessions after that read also ends this one.
   */
  async start(
    institutionId: InstitutionId,
    accountId: AccountId,
    accountEpoch: SessionEpoch,
  ): Promise<string> {
    const token = newSessionToken();
    const createdAt = this.clock.now();
    const expiresAt = new Date(createdAt.getTime() + SESSION_LIFETIME_MS);
    const ctx: RequestContext = { institutionId, accountId, actor: accountActor(accountId) };
    await this.tenantDb.run(ctx, (trx) =>
      trx
        .insertInto('platform.session')
        .values({
          institution_id: institutionId,
          account_id: accountId,
          token_hash: hashSessionToken(token),
          account_epoch: accountEpoch,
          created_at: createdAt,
          expires_at: expiresAt,
        })
        .execute(),
    );
    return token;
  }

  /**
   * The session the token belongs to at the context's institution, if it is unexpired, not revoked, and its account
   * is still an active member there. Null otherwise.
   */
  async findActive(ctx: RequestContext, token: string): Promise<ActiveSession | null> {
    const now = this.clock.now();
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.session as s')
        .innerJoin('platform.membership as m', (join) =>
          join
            .onRef('m.institution_id', '=', 's.institution_id')
            .onRef('m.account_id', '=', 's.account_id'),
        )
        .select(['s.id', 's.account_id', 's.account_epoch', 's.mfa_verified_at', 'm.mfa_required'])
        .where('s.token_hash', '=', hashSessionToken(token))
        .where('s.institution_id', '=', ctx.institutionId)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', now)
        .where('m.status', '=', ACTIVE_MEMBERSHIP)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : {
          id: parseSessionId(row.id),
          accountId: parseAccountId(row.account_id),
          accountEpoch: parseSessionEpoch(row.account_epoch),
          mfaVerified: row.mfa_verified_at !== null,
          membershipRequiresMfa: row.mfa_required,
        };
  }

  /** Ends the session now. The row stays: the app never deletes. */
  async revoke(ctx: RequestContext, sessionId: SessionId): Promise<void> {
    const now = this.clock.now();
    await this.tenantDb.run(ctx, (trx) =>
      trx
        .updateTable('platform.session')
        .set({ revoked_at: now })
        .where('id', '=', sessionId)
        .where('revoked_at', 'is', null)
        .execute(),
    );
  }
}
