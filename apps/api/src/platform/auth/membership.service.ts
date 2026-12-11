import { Injectable } from '@nestjs/common';
import { liveGrantOf, type LiveGrant } from '../access/live-grant';
import { rolesRequireMfa } from '../access/role-mfa';
import { Clock } from '../clock/clock';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { parseMembershipId, type AccountId, type MembershipId } from '../ids';

/** The statuses a membership can have. Only an active member signs in at the institution. */
export const MEMBERSHIP_STATUSES = ['active', 'suspended'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** The membership status that lets an account sign in at an institution. */
export const ACTIVE_MEMBERSHIP: MembershipStatus = 'active';

/** An active membership, as a sign-in needs it. */
export interface ActiveMembership {
  readonly id: MembershipId;
  /** A role the member holds requires multi-factor sign-in. */
  readonly rolesRequireMfa: boolean;
}

/**
 * Who may enter an institution: the accounts that belong to it (memberships, institution-owned rows), and the operators
 * that a live support grant of the institution lets in.
 */
@Injectable()
export class MembershipService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
  ) {}

  /** The account's membership of the context's institution if it is active. Null otherwise. */
  async findActive(ctx: RequestContext, accountId: AccountId): Promise<ActiveMembership | null> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.membership as m')
        .select((eb) => ['m.id', rolesRequireMfa(eb.ref('m.id')).as('roles_require_mfa')])
        .where('m.institution_id', '=', ctx.institutionId)
        .where('m.account_id', '=', accountId)
        .where('m.status', '=', ACTIVE_MEMBERSHIP)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : { id: parseMembershipId(row.id), rolesRequireMfa: row.roles_require_mfa === true };
  }

  /**
   * The live support grant the context's institution gave the account, if the account is an operator: not revoked and
   * not at its end by the app's clock. Null otherwise.
   */
  async findLiveGrant(ctx: RequestContext, accountId: AccountId): Promise<LiveGrant | null> {
    const now = this.clock.now();
    return this.tenantDb.run(ctx, (trx) =>
      liveGrantOf(trx, { institutionId: ctx.institutionId, accountId }, now),
    );
  }
}
