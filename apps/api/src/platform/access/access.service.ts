import { Injectable } from '@nestjs/common';
import { ACTIVE_MEMBERSHIP } from '../auth/membership.service';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { parseMembershipId, type MembershipId } from '../ids';
import { isPermissionKey, sortedKeys, type PermissionKey } from './permissions';
import { parseAssignedScope, scopeCovers, type AssignedScope, type Scope } from './scope';

/** A key the caller holds, through one live assignment of a live role. */
interface Grant {
  readonly key: string;
  readonly scope: AssignedScope;
  /** The caller's membership, which holds the assignment. */
  readonly membershipId: MembershipId;
}

/**
 * Permission checks: what the signed-in account of a context may do at its institution. Read from the database on every
 * check, never cached, so a change to a role or an assignment applies to the next request. Only live rows count: an
 * archived role, key or assignment never does, nor an assignment at an archived campus, nor a suspended membership.
 */
@Injectable()
export class Access {
  constructor(private readonly tenantDb: TenantDb) {}

  /**
   * True when the context's account holds the key at the scope. With no scope the check is institution-wide, which only
   * an institution assignment satisfies. Always false for a context without an account.
   */
  async can(ctx: RequestContext, key: PermissionKey, scope?: Scope): Promise<boolean> {
    const grants = await this.grants(ctx, key);
    return grants.some((grant) => scopeCovers(grant.scope, scope, grant.membershipId));
  }

  /** Every key the context's account holds at any scope, each once, in code-point order. Empty without an account. */
  async permissionsOf(ctx: RequestContext): Promise<PermissionKey[]> {
    const grants = await this.grants(ctx, null);
    // A key the code no longer defines grants nothing, so it is not listed.
    return sortedKeys(grants.map((grant) => grant.key).filter(isPermissionKey));
  }

  /** The context's account's grants of the key, or of every key when key is null. */
  private async grants(ctx: RequestContext, key: PermissionKey | null): Promise<Grant[]> {
    const { accountId } = ctx;
    if (accountId === null) {
      return [];
    }
    const rows = await this.tenantDb.run(ctx, (trx) => {
      const query = trx
        .selectFrom('platform.membership as m')
        .innerJoin('platform.role_assignment as ra', (join) =>
          join
            .onRef('ra.institution_id', '=', 'm.institution_id')
            .onRef('ra.membership_id', '=', 'm.id'),
        )
        .innerJoin('platform.role as r', (join) =>
          join.onRef('r.institution_id', '=', 'ra.institution_id').onRef('r.id', '=', 'ra.role_id'),
        )
        .innerJoin('platform.role_permission as rp', (join) =>
          join.onRef('rp.institution_id', '=', 'r.institution_id').onRef('rp.role_id', '=', 'r.id'),
        )
        // Only campus scopes name a campus; the foreign key makes it exist, so no row here means no campus scope.
        .leftJoin('platform.campus as c', (join) =>
          join
            .onRef('c.institution_id', '=', 'ra.institution_id')
            .onRef('c.id', '=', 'ra.campus_id'),
        )
        .select(['m.id as membership_id', 'ra.scope_type', 'ra.campus_id', 'rp.permission_key'])
        .where('m.institution_id', '=', ctx.institutionId)
        .where('m.account_id', '=', accountId)
        .where('m.status', '=', ACTIVE_MEMBERSHIP)
        .where('ra.archived_at', 'is', null)
        .where('r.archived_at', 'is', null)
        .where('rp.archived_at', 'is', null)
        .where('c.archived_at', 'is', null);
      return (key === null ? query : query.where('rp.permission_key', '=', key)).execute();
    });
    return rows.map((row) => ({
      key: row.permission_key,
      scope: parseAssignedScope(row),
      membershipId: parseMembershipId(row.membership_id),
    }));
  }
}
