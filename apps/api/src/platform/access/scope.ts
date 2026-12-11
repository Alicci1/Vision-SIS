import {
  parseCampusId,
  type CampusId,
  type DepartmentId,
  type MembershipId,
  type ProgramId,
} from '../ids';

/** Where a permission holds: the whole institution, one campus, department or program, or the holder's own records. */
export const SCOPE_TYPES = ['institution', 'campus', 'department', 'program', 'own'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

/**
 * What a permission check asks about: the whole institution (the context's, so it names no id), or one campus,
 * department or program, or the records of one membership (own).
 */
export type Scope =
  | { readonly type: 'institution' }
  | { readonly type: 'campus'; readonly id: CampusId }
  | { readonly type: 'department'; readonly id: DepartmentId }
  | { readonly type: 'program'; readonly id: ProgramId }
  | { readonly type: 'own'; readonly id: MembershipId };

/**
 * The scope of a role assignment as stored. Departments and programs have no table yet, so no assignment can be scoped
 * to one: the database refuses those scope types until the phase that adds each table.
 */
export type AssignedScope =
  | { readonly type: 'institution' }
  | { readonly type: 'campus'; readonly campusId: CampusId }
  | { readonly type: 'own' };

/** The scope columns of a platform.role_assignment row. */
export interface AssignedScopeRow {
  readonly scope_type: string;
  readonly campus_id: string | null;
}

/** The assignment's scope. Throws for a combination the database does not allow. */
export function parseAssignedScope(row: AssignedScopeRow): AssignedScope {
  if (row.scope_type === 'institution' || row.scope_type === 'own') {
    return { type: row.scope_type };
  }
  if (row.scope_type === 'campus' && row.campus_id !== null) {
    return { type: 'campus', campusId: parseCampusId(row.campus_id) };
  }
  throw new Error('Unexpected role assignment scope');
}

// The database compares UUIDs without regard to case, so the scope rules do too.
function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * True when an assignment at the assigned scope grants its permissions at the requested scope. No requested scope means
 * the whole institution. An institution assignment covers every scope; a campus assignment covers checks at that
 * campus only; an own assignment covers checks of the holder's own membership only (holderMembershipId).
 */
export function scopeCovers(
  assigned: AssignedScope,
  requested: Scope | undefined,
  holderMembershipId: MembershipId,
): boolean {
  switch (assigned.type) {
    case 'institution':
      return true;
    case 'campus':
      return requested?.type === 'campus' && sameId(requested.id, assigned.campusId);
    case 'own':
      return requested?.type === 'own' && sameId(requested.id, holderMembershipId);
    default: {
      const unknown: never = assigned;
      throw new Error(`Unknown assignment scope: ${String(unknown)}`);
    }
  }
}
