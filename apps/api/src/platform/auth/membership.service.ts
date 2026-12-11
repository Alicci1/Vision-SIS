import { Injectable } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import type { AccountId } from '../ids';

/** The statuses a membership can have. Only an active member signs in at the institution. */
export const MEMBERSHIP_STATUSES = ['active', 'suspended'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** The membership status that lets an account sign in at an institution. */
export const ACTIVE_MEMBERSHIP: MembershipStatus = 'active';

/** Which accounts belong to an institution. Memberships are institution-owned rows. */
@Injectable()
export class MembershipService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** True when the account is an active member of the context's institution. */
  async isActiveMember(ctx: RequestContext, accountId: AccountId): Promise<boolean> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.membership')
        .select('id')
        .where('institution_id', '=', ctx.institutionId)
        .where('account_id', '=', accountId)
        .where('status', '=', ACTIVE_MEMBERSHIP)
        .executeTakeFirst(),
    );
    return row !== undefined;
  }
}
