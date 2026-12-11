import { expressionBuilder, type Expression, type ExpressionWrapper, type SqlBool } from 'kysely';
import type { DB } from '../db/generated/db';

/**
 * True, in SQL, when the membership holds a live role that requires multi-factor sign-in through a live assignment, at
 * any scope but an archived campus. Selected inside the query that needs it (the session check on every request, and
 * the sign-in), so a change to a member's roles applies to their next request. False for no membership (null), as for
 * an operator's session.
 */
export function rolesRequireMfa(
  membershipId: Expression<string | null>,
): ExpressionWrapper<DB, never, SqlBool> {
  const eb = expressionBuilder<DB>();
  return eb.exists(
    eb
      .selectFrom('platform.role_assignment as ra')
      .innerJoin('platform.role as r', (join) =>
        join.onRef('r.institution_id', '=', 'ra.institution_id').onRef('r.id', '=', 'ra.role_id'),
      )
      // Only campus scopes name a campus; the foreign key makes it exist, so no row here means no campus scope.
      .leftJoin('platform.campus as c', (join) =>
        join.onRef('c.institution_id', '=', 'ra.institution_id').onRef('c.id', '=', 'ra.campus_id'),
      )
      .select('ra.id')
      .where('ra.membership_id', '=', membershipId)
      .where('ra.archived_at', 'is', null)
      .where('r.archived_at', 'is', null)
      .where('c.archived_at', 'is', null)
      .where('r.requires_mfa', '=', true),
  );
}
