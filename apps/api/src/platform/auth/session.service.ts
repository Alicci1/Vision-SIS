import { Injectable } from '@nestjs/common';
import { rolesRequireMfa } from '../access/role-mfa';
import { accountActor, operatorActor } from '../actor';
import { Clock } from '../clock/clock';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import {
  parseAccountId,
  parseMembershipId,
  parseSessionId,
  parseSupportGrantId,
  type AccountId,
  type InstitutionId,
  type SessionId,
} from '../ids';
import { parseAuthMethod, type AuthMethod } from './auth-method';
import { ACTIVE_MEMBERSHIP } from './membership.service';
import { SESSION_LIFETIME_MS } from './session-cookie';
import { parseSessionEpoch, type SessionEpoch } from './session-epoch';
import type { SessionStanding } from './session-standing';
import { hashSessionToken, newSessionToken } from './session-token';

/** The columns of a session row that say what it signs in as, with its grant's end when it is an operator's. */
interface StandingRow {
  readonly membership_id: string | null;
  readonly support_grant_id: string | null;
  readonly grant_expires_at: Date | null;
}

/** The session's standing. Throws for a row with neither link, which the database refuses. */
function standingOf(row: StandingRow): SessionStanding {
  if (row.membership_id !== null) {
    return { kind: 'member', membershipId: parseMembershipId(row.membership_id) };
  }
  if (row.support_grant_id !== null && row.grant_expires_at !== null) {
    return {
      kind: 'operator',
      grant: { id: parseSupportGrantId(row.support_grant_id), expiresAt: row.grant_expires_at },
    };
  }
  throw new Error('A session links neither a membership nor a support grant');
}

/** A session that is still valid, the account it signs in, and the account's session counter when it began. */
export interface ActiveSession {
  readonly id: SessionId;
  readonly accountId: AccountId;
  /** Compared with the account's counter now: if that has moved, the account's sessions were ended since. */
  readonly accountEpoch: SessionEpoch;
  /** The session has passed multi-factor sign-in. */
  readonly mfaVerified: boolean;
  /** How the session was signed in. */
  readonly authMethod: AuthMethod;
  /** A role the account holds at the session's school requires multi-factor sign-in, as its roles stand now. */
  readonly rolesRequireMfa: boolean;
  /** A member's session, or an operator's under a support grant that is live now. */
  readonly standing: SessionStanding;
}

/** A session to start: whose, where, and what its sign-in checked. */
export interface NewSession {
  readonly institutionId: InstitutionId;
  readonly accountId: AccountId;
  /** The account's session counter, read together with the credential the sign-in checked. */
  readonly accountEpoch: SessionEpoch;
  /** How the sign-in was made: with the account's password, or through the school's provider. */
  readonly authMethod: AuthMethod;
  /** The sign-in already counts as multi-factor: the session starts verified, at the moment it begins. */
  readonly mfaVerified: boolean;
  /** What the sign-in found the account to be here: a member, or an operator under a live support grant. */
  readonly standing: SessionStanding;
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
   * Starts a 12-hour session for the account at the institution, recorded as the account's own act (an operator's under
   * operator:<id>), and returns the cookie's token. The session counter is the one read with the credential that was
   * checked, so a change that ended the account's sessions after that read also ends this one. A member's session links
   * the membership, an operator's the support grant; the grant's end ends the session too, checked on every request.
   */
  async start(session: NewSession): Promise<string> {
    const { institutionId, accountId, standing } = session;
    const token = newSessionToken();
    const createdAt = this.clock.now();
    const expiresAt = new Date(createdAt.getTime() + SESSION_LIFETIME_MS);
    const actor = standing.kind === 'operator' ? operatorActor(accountId) : accountActor(accountId);
    const ctx: RequestContext = { institutionId, accountId, actor };
    await this.tenantDb.run(ctx, (trx) =>
      trx
        .insertInto('platform.session')
        .values({
          institution_id: institutionId,
          account_id: accountId,
          membership_id: standing.kind === 'member' ? standing.membershipId : null,
          support_grant_id: standing.kind === 'operator' ? standing.grant.id : null,
          token_hash: hashSessionToken(token),
          account_epoch: session.accountEpoch,
          auth_method: session.authMethod,
          created_at: createdAt,
          expires_at: expiresAt,
          mfa_verified_at: session.mfaVerified ? createdAt : null,
        })
        .execute(),
    );
    return token;
  }

  /**
   * The session the token belongs to at the context's institution, if it is unexpired and not revoked, and it is either
   * a member's whose membership is still active there, or an operator's whose support grant is still live: started, not
   * revoked and not at its end. Null otherwise. Whether the account is still an operator is the caller's check, on the
   * account.
   */
  async findActive(ctx: RequestContext, token: string): Promise<ActiveSession | null> {
    const now = this.clock.now();
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.session as s')
        .leftJoin('platform.membership as m', (join) =>
          join
            .onRef('m.institution_id', '=', 's.institution_id')
            .onRef('m.id', '=', 's.membership_id'),
        )
        .leftJoin('platform.support_grant as g', (join) =>
          join
            .onRef('g.institution_id', '=', 's.institution_id')
            .onRef('g.id', '=', 's.support_grant_id'),
        )
        .select((eb) => [
          's.id',
          's.account_id',
          's.account_epoch',
          's.auth_method',
          's.mfa_verified_at',
          's.membership_id',
          's.support_grant_id',
          'g.expires_at as grant_expires_at',
          rolesRequireMfa(eb.ref('m.id')).as('roles_require_mfa'),
        ])
        .where('s.token_hash', '=', hashSessionToken(token))
        .where('s.institution_id', '=', ctx.institutionId)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', now)
        .where((eb) =>
          eb.or([
            eb.and([eb('s.membership_id', 'is not', null), eb('m.status', '=', ACTIVE_MEMBERSHIP)]),
            eb.and([
              eb('s.support_grant_id', 'is not', null),
              eb('g.created_at', '<=', now),
              eb('g.revoked_at', 'is', null),
              eb('g.expires_at', '>', now),
            ]),
          ]),
        )
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : {
          id: parseSessionId(row.id),
          accountId: parseAccountId(row.account_id),
          accountEpoch: parseSessionEpoch(row.account_epoch),
          mfaVerified: row.mfa_verified_at !== null,
          authMethod: parseAuthMethod(row.auth_method),
          rolesRequireMfa: row.roles_require_mfa === true,
          standing: standingOf(row),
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
