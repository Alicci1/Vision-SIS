import { Injectable } from '@nestjs/common';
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
  /** The membership requires multi-factor sign-in. A stand-in until Task 9 reads the member's roles. */
  readonly mfaRequired: boolean;
}

/** Which accounts belong to an institution. Memberships are institution-owned rows. */
@Injectable()
export class MembershipService {
  constructor(private readonly tenantDb: TenantDb) {}

  /** The account's membership of the context's institution if it is active. Null otherwise. */
  async findActive(ctx: RequestContext, accountId: AccountId): Promise<ActiveMembership | null> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.membership')
        .select('mfa_required')
        .where('institution_id', '=', ctx.institutionId)
        .where('account_id', '=', accountId)
        .where('status', '=', ACTIVE_MEMBERSHIP)
        .executeTakeFirst(),
    );
    return row === undefined ? null : { mfaRequired: row.mfa_required };
  }
}
