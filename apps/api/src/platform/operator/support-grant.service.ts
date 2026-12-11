import { Injectable } from '@nestjs/common';
import { ACTIVE_ACCOUNT } from '../auth/account.service';
import type { EmailKey } from '../auth/email-key';
import { Clock } from '../clock/clock';
import { SystemDb } from '../db/system-db';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import {
  parseAccountId,
  parseSupportGrantId,
  type AccountId,
  type MembershipId,
  type SupportGrantId,
} from '../ids';
import { HOUR_MS } from './support-grant-hours';
import type { SupportGrantStatus } from './support-grant.response';

/** A support grant as the routes show it, with its status at the moment it was read. */
export interface SupportGrantView {
  readonly id: SupportGrantId;
  readonly operatorEmail: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly status: SupportGrantStatus;
}

/** A grant to give: by whom, to which operator account (its email as sign-in normalises it), for how long. */
export interface NewSupportGrant {
  readonly approvedBy: MembershipId;
  readonly operatorEmail: EmailKey;
  readonly hours: number;
}

/** A grant row joined with its operator's email. */
interface GrantRow {
  readonly id: string;
  readonly email: string;
  readonly created_at: Date;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
}

function statusAt(row: GrantRow, now: Date): SupportGrantStatus {
  if (row.revoked_at !== null) {
    return 'revoked';
  }
  return row.expires_at > now ? 'active' : 'expired';
}

function viewOf(row: GrantRow, now: Date): SupportGrantView {
  return {
    id: parseSupportGrantId(row.id),
    operatorEmail: row.email,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    status: statusAt(row, now),
  };
}

/**
 * Support grants: an institution's administrator lets one operator account in for 1 to 72 hours, and may revoke it at
 * any time. Grants are the institution's rows, under row security; times come from the app's clock. Nothing is deleted:
 * revoking sets revoked_at and keeps the row. An operator's session under a grant is checked against it on every
 * request (AuthGuard, Access), so revoking it, or its end, refuses the session at once.
 */
@Injectable()
export class SupportGrantService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly systemDb: SystemDb,
    private readonly clock: Clock,
  ) {}

  /**
   * Gives the grant at the context's institution, from now by the app's clock, recorded under the context's actor. Null
   * when no active operator account has the email.
   */
  async give(ctx: RequestContext, grant: NewSupportGrant): Promise<SupportGrantView | null> {
    const operator = await this.findOperator(grant.operatorEmail);
    if (operator === null) {
      return null;
    }
    const createdAt = this.clock.now();
    const expiresAt = new Date(createdAt.getTime() + grant.hours * HOUR_MS);
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .insertInto('platform.support_grant')
        .values({
          institution_id: ctx.institutionId,
          operator_account_id: operator.id,
          approved_by_membership_id: grant.approvedBy,
          created_at: createdAt,
          expires_at: expiresAt,
        })
        .returning(['id', 'created_at', 'expires_at', 'revoked_at'])
        .executeTakeFirstOrThrow(),
    );
    return viewOf({ ...row, email: operator.email }, createdAt);
  }

  /** The context's institution's grants, newest first, each with its status now. Another school's are never seen. */
  async list(ctx: RequestContext): Promise<SupportGrantView[]> {
    const now = this.clock.now();
    const rows = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.support_grant as g')
        .innerJoin('platform.account as a', 'a.id', 'g.operator_account_id')
        .select(['g.id', 'a.email', 'g.created_at', 'g.expires_at', 'g.revoked_at'])
        .where('g.institution_id', '=', ctx.institutionId)
        .orderBy('g.created_at', 'desc')
        .orderBy('g.id')
        .execute(),
    );
    return rows.map((row) => viewOf(row, now));
  }

  /**
   * Revokes the grant now, by the app's clock, if it is not revoked yet; a grant already revoked keeps the moment it was.
   * True when the institution has the grant, false for an unknown id or another school's.
   */
  async revoke(ctx: RequestContext, id: SupportGrantId): Promise<boolean> {
    const now = this.clock.now();
    return this.tenantDb.run(ctx, async (trx) => {
      const revoked = await trx
        .updateTable('platform.support_grant')
        .set({ revoked_at: now })
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('revoked_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (revoked !== undefined) {
        return true;
      }
      const existing = await trx
        .selectFrom('platform.support_grant')
        .select('id')
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .executeTakeFirst();
      return existing !== undefined;
    });
  }

  /** The active operator account with the email. Null when there is none. */
  private async findOperator(
    email: EmailKey,
  ): Promise<{ readonly id: AccountId; readonly email: string } | null> {
    const row = await this.systemDb.run((trx) =>
      trx
        .selectFrom('platform.account')
        .select(['id', 'email'])
        .where('email', '=', email)
        .where('is_operator', '=', true)
        .where('status', '=', ACTIVE_ACCOUNT)
        .executeTakeFirst(),
    );
    return row === undefined ? null : { id: parseAccountId(row.id), email: row.email };
  }
}
