import { Injectable } from '@nestjs/common';
import { rolesRequireMfa } from '../access/role-mfa';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import type { AccountId } from '../ids';

/** The statuses a membership can have. Only an active member signs in at the institution. */
export const MEMBERSHIP_STATUSES = ['active', 'suspended'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** The membership status that lets an account sign in at an institution. */
export const ACTIVE_MEMBERSHIP: MembershipStatus = 'active';

/** An active membership, as a sign-in needs it. */
export interface ActiveMembership {
  /** A role the member holds requires multi-factor sign-in. */
  readonly rolesRequireMfa: boolean;
}

/** Which accounts belong to an institution. Memberships are institution-owned rows. */
@Injectable()
export class MembershipService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** The account's membership of the context's institution if it is active. Null otherwise. */
  async findActive(ctx: RequestContext, accountId: AccountId): Promise<ActiveMembership | null> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.membership as m')
        .select((eb) => [rolesRequireMfa(eb.ref('m.id')).as('roles_require_mfa')])
        .where('m.institution_id', '=', ctx.institutionId)
        .where('m.account_id', '=', accountId)
        .where('m.status', '=', ACTIVE_MEMBERSHIP)
        .executeTakeFirst(),
    );
    return row === undefined ? null : { rolesRequireMfa: row.roles_require_mfa === true };
  }
}
