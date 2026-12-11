import { ACTIVE_MEMBERSHIP } from '../auth/membership.service';
import type { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import type { InstitutionId } from '../ids';
import type { PermissionKey } from './permissions';
import { refused, type Outcome } from './role-outcome';

/** The key every role route needs, institution-wide. */
export const MANAGE_ROLES = 'platform.role.manage' satisfies PermissionKey;

/** How the API description explains a last_role_manager refusal. */
export const LAST_ROLE_MANAGER =
  'last_role_manager: the change would leave no active member holding platform.role.manage institution-wide.';

/** Thrown inside the transaction of a change that would leave no role manager, so that the change is rolled back. */
class LastRoleManager extends Error {}

/**
 * Locks every role row of the institution until the transaction ends. Every change that could remove a role manager
 * takes this lock first, so such changes run one at a time per institution and each sees the one before it.
 */
async function lockRoles(trx: Tx, institutionId: InstitutionId): Promise<void> {
  await trx
    .selectFrom('platform.role')
    .select('id')
    .where('institution_id', '=', institutionId)
    // One order for everyone, so two transactions never wait on each other's half.
    .orderBy('id')
    // Blocks other such changes without blocking new links to a role, which only take a key share lock.
    .forNoKeyUpdate()
    .execute();
}

/**
 * True when someone can still manage the institution's roles: an active membership holds platform.role.manage
 * institution-wide through a live assignment of a live role with the live key. What Access.can counts for a check with
 * no scope, for anyone.
 */
async function hasRoleManager(trx: Tx, institutionId: InstitutionId): Promise<boolean> {
  const row = await trx
    .selectFrom('platform.role_assignment as ra')
    .innerJoin('platform.membership as m', (join) =>
      join
        .onRef('m.institution_id', '=', 'ra.institution_id')
        .onRef('m.id', '=', 'ra.membership_id'),
    )
    .innerJoin('platform.role as r', (join) =>
      join.onRef('r.institution_id', '=', 'ra.institution_id').onRef('r.id', '=', 'ra.role_id'),
    )
    .innerJoin('platform.role_permission as rp', (join) =>
      join.onRef('rp.institution_id', '=', 'r.institution_id').onRef('rp.role_id', '=', 'r.id'),
    )
    .select('ra.id')
    .where('ra.institution_id', '=', institutionId)
    .where('ra.scope_type', '=', 'institution')
    .where('ra.archived_at', 'is', null)
    .where('m.status', '=', ACTIVE_MEMBERSHIP)
    .where('r.archived_at', 'is', null)
    .where('rp.archived_at', 'is', null)
    .where('rp.permission_key', '=', MANAGE_ROLES)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Runs a change that could remove a role manager (a key taken from a role, a role or an assignment archived) in one
 * transaction of the context's institution, and keeps it only when the institution still has a role manager after it.
 * Otherwise the change is rolled back and refused as last_role_manager: with nobody left to manage roles, only a
 * database operator could repair the school.
 */
export async function keepingRoleManager<T>(
  tenantDb: TenantDb,
  ctx: RequestContext,
  change: (trx: Tx) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
  try {
    return await tenantDb.run(ctx, async (trx) => {
      await lockRoles(trx, ctx.institutionId);
      const outcome = await change(trx);
      if (outcome.ok && !(await hasRoleManager(trx, ctx.institutionId))) {
        throw new LastRoleManager('The change would leave no role manager');
      }
      return outcome;
    });
  } catch (error: unknown) {
    if (error instanceof LastRoleManager) {
      return refused('last_role_manager');
    }
    throw error;
  }
}
