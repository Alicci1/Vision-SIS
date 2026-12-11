import { Injectable } from '@nestjs/common';
import { Clock } from '../clock/clock';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import { isUniqueViolation } from '../db/unique-violation';
import {
  parseCampusId,
  parseMembershipId,
  parseRoleAssignmentId,
  parseRoleId,
  type CampusId,
  type MembershipId,
  type RoleAssignmentId,
  type RoleId,
} from '../ids';
import { keepingRoleManager } from './role-managers';
import { done, refused, type Outcome } from './role-outcome';
import { findLiveRole } from './role-queries';
import { parseAssignedScope, type AssignedScope, type ScopeType } from './scope';

/** The name of the index that allows one live assignment of a role at a scope per member (0012). */
const ASSIGNMENT_UNIQUE = 'role_assignment_unique';

/** A live assignment as the API shows it. */
export interface AssignmentView {
  readonly id: RoleAssignmentId;
  readonly roleId: RoleId;
  readonly membershipId: MembershipId;
  readonly scope: AssignedScope;
}

/** A scope as a request names it: its type, and the id of the thing at it for the types that name one. */
export interface RequestedScope {
  readonly type: ScopeType;
  readonly id: string | undefined;
}

/** A member of the institution to hold a role, and where. */
export interface NewAssignment {
  readonly membershipId: MembershipId;
  readonly scope: RequestedScope;
}

/** An assignment row's columns the API shows. */
interface AssignmentRow {
  readonly id: string;
  readonly role_id: string;
  readonly membership_id: string;
  readonly scope_type: string;
  readonly campus_id: string | null;
}

const ASSIGNMENT_COLUMNS = ['id', 'role_id', 'membership_id', 'scope_type', 'campus_id'] as const;

/**
 * The scope an assignment would be stored with. Null for department and program scopes, which wait for their tables. A
 * campus scope's id was validated with the request, so a missing one is a programming error.
 */
function assignableScope(scope: RequestedScope): AssignedScope | null {
  switch (scope.type) {
    case 'institution':
    case 'own':
      return { type: scope.type };
    case 'campus':
      return { type: 'campus', campusId: parseCampusId(scope.id) };
    case 'department':
    case 'program':
      return null;
    default: {
      const unknown: never = scope.type;
      throw new Error(`Unknown scope type: ${String(unknown)}`);
    }
  }
}

function assignmentView(row: AssignmentRow): AssignmentView {
  return {
    id: parseRoleAssignmentId(row.id),
    roleId: parseRoleId(row.role_id),
    membershipId: parseMembershipId(row.membership_id),
    scope: parseAssignedScope(row),
  };
}

/** True when the membership is one of the institution's, whatever its status. */
async function isMember(
  trx: Tx,
  ctx: RequestContext,
  membershipId: MembershipId,
): Promise<boolean> {
  const row = await trx
    .selectFrom('platform.membership')
    .select('id')
    .where('id', '=', membershipId)
    .where('institution_id', '=', ctx.institutionId)
    .executeTakeFirst();
  return row !== undefined;
}

/** True when the campus is a live campus of the institution. */
async function isLiveCampus(trx: Tx, ctx: RequestContext, campusId: CampusId): Promise<boolean> {
  const row = await trx
    .selectFrom('platform.campus')
    .select('id')
    .where('id', '=', campusId)
    .where('institution_id', '=', ctx.institutionId)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Who holds a role of the institution, and where. Assignments are made and archived inside the context's institution,
 * recorded under the context's actor, and never deleted. Every id is looked up in the institution: one that is
 * archived, another school's or unknown is refused as not found. Archiving the last role manager's assignment is
 * refused as last_role_manager.
 */
@Injectable()
export class RoleAssignmentService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
  ) {}

  /** The role's live assignments, oldest first. Refused when the role is not live. */
  async list(ctx: RequestContext, roleId: RoleId): Promise<Outcome<AssignmentView[]>> {
    return this.tenantDb.run(ctx, async (trx) => {
      if ((await findLiveRole(trx, ctx.institutionId, roleId)) === undefined) {
        return refused('role_not_found');
      }
      const rows = await trx
        .selectFrom('platform.role_assignment')
        .select(ASSIGNMENT_COLUMNS)
        .where('institution_id', '=', ctx.institutionId)
        .where('role_id', '=', roleId)
        .where('archived_at', 'is', null)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      return done(rows.map(assignmentView));
    });
  }

  /**
   * Assigns the role to the member at the scope. Refused for a department or program scope, for a role, membership or
   * campus that is not the institution's (or is archived), and for an assignment the member already holds.
   */
  async assign(
    ctx: RequestContext,
    roleId: RoleId,
    assignment: NewAssignment,
  ): Promise<Outcome<AssignmentView>> {
    const scope = assignableScope(assignment.scope);
    if (scope === null) {
      return refused('scope_not_available');
    }
    try {
      return await this.tenantDb.run(ctx, async (trx) => {
        if ((await findLiveRole(trx, ctx.institutionId, roleId)) === undefined) {
          return refused('role_not_found');
        }
        if (!(await isMember(trx, ctx, assignment.membershipId))) {
          return refused('membership_not_found');
        }
        if (scope.type === 'campus' && !(await isLiveCampus(trx, ctx, scope.campusId))) {
          return refused('campus_not_found');
        }
        const row = await trx
          .insertInto('platform.role_assignment')
          .values({
            institution_id: ctx.institutionId,
            membership_id: assignment.membershipId,
            role_id: roleId,
            scope_type: scope.type,
            campus_id: scope.type === 'campus' ? scope.campusId : null,
          })
          .returning(ASSIGNMENT_COLUMNS)
          .executeTakeFirstOrThrow();
        return done(assignmentView(row));
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error, ASSIGNMENT_UNIQUE)) {
        return refused('assignment_exists');
      }
      throw error;
    }
  }

  /**
   * Archives the assignment of the role. Refused when the role is not live, when the assignment is not its live one,
   * or when its holder is the last role manager.
   */
  async archive(
    ctx: RequestContext,
    roleId: RoleId,
    assignmentId: RoleAssignmentId,
  ): Promise<Outcome<null>> {
    return keepingRoleManager(this.tenantDb, ctx, async (trx) => {
      if ((await findLiveRole(trx, ctx.institutionId, roleId)) === undefined) {
        return refused('role_not_found');
      }
      const result = await trx
        .updateTable('platform.role_assignment')
        .set({ archived_at: this.clock.now() })
        .where('id', '=', assignmentId)
        .where('role_id', '=', roleId)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n ? done(null) : refused('assignment_not_found');
    });
  }
}
