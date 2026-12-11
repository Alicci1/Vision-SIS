// The scope rules alone: which assignment satisfies which check. With the database: access-scope.int.spec.ts.
import { describe, expect, it } from 'vitest';
import { isPermissionKey, PERMISSIONS } from '../src/platform/access/permissions';
import {
  parseAssignedScope,
  scopeCovers,
  type AssignedScope,
  type Scope,
} from '../src/platform/access/scope';
import {
  parseCampusId,
  parseDepartmentId,
  parseMembershipId,
  parseProgramId,
} from '../src/platform/ids';

const CAMPUS = parseCampusId('3f1c2a9e-8b7d-4c6e-9a5f-0d1e2f3a4b5c');
const OTHER_CAMPUS = parseCampusId('9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d');
const HOLDER = parseMembershipId('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e');
const SOMEONE_ELSE = parseMembershipId('2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f');

const institution: AssignedScope = { type: 'institution' };
const campus: AssignedScope = { type: 'campus', campusId: CAMPUS };
const own: AssignedScope = { type: 'own' };

/** A check at every scope type, each naming the given id where its type names one. */
function everyScope(id: string): Scope[] {
  return [
    { type: 'institution' },
    { type: 'campus', id: parseCampusId(id) },
    { type: 'department', id: parseDepartmentId(id) },
    { type: 'program', id: parseProgramId(id) },
    { type: 'own', id: parseMembershipId(id) },
  ];
}

describe('scopeCovers', () => {
  it('lets an institution assignment satisfy every check, with or without a scope', () => {
    expect(scopeCovers(institution, undefined, HOLDER)).toBe(true);
    for (const scope of everyScope(CAMPUS)) {
      expect(scopeCovers(institution, scope, HOLDER)).toBe(true);
    }
  });

  it('lets a campus assignment satisfy a check at that campus only', () => {
    expect(scopeCovers(campus, { type: 'campus', id: CAMPUS }, HOLDER)).toBe(true);
    const upperCase = parseCampusId(CAMPUS.toUpperCase());
    expect(scopeCovers(campus, { type: 'campus', id: upperCase }, HOLDER)).toBe(true);
    expect(scopeCovers(campus, { type: 'campus', id: OTHER_CAMPUS }, HOLDER)).toBe(false);
    expect(scopeCovers(campus, undefined, HOLDER)).toBe(false);
    for (const scope of everyScope(CAMPUS).filter((s) => s.type !== 'campus')) {
      expect(scopeCovers(campus, scope, HOLDER)).toBe(false);
    }
  });

  it("lets an own assignment satisfy a check of the holder's own membership only", () => {
    expect(scopeCovers(own, { type: 'own', id: HOLDER }, HOLDER)).toBe(true);
    expect(scopeCovers(own, { type: 'own', id: SOMEONE_ELSE }, HOLDER)).toBe(false);
    expect(scopeCovers(own, undefined, HOLDER)).toBe(false);
    for (const scope of everyScope(HOLDER).filter((s) => s.type !== 'own')) {
      expect(scopeCovers(own, scope, HOLDER)).toBe(false);
    }
  });
});

describe('parseAssignedScope', () => {
  it('reads the scopes the database holds', () => {
    expect(parseAssignedScope({ scope_type: 'institution', campus_id: null })).toEqual(institution);
    expect(parseAssignedScope({ scope_type: 'campus', campus_id: CAMPUS })).toEqual(campus);
    expect(parseAssignedScope({ scope_type: 'own', campus_id: null })).toEqual(own);
  });

  it.each([
    { scope_type: 'campus', campus_id: null },
    { scope_type: 'department', campus_id: null },
    { scope_type: 'program', campus_id: null },
    { scope_type: 'galaxy', campus_id: null },
  ])('refuses $scope_type with campus $campus_id, which the database does not allow', (row) => {
    expect(() => parseAssignedScope(row)).toThrow(/assignment scope/);
  });
});

describe('isPermissionKey', () => {
  it('knows every key in PERMISSIONS and nothing else', () => {
    for (const key of PERMISSIONS) {
      expect(isPermissionKey(key)).toBe(true);
    }
    for (const value of ['platform.nothing.manage', 'PLATFORM.ROLE.MANAGE', '', 42, null]) {
      expect(isPermissionKey(value)).toBe(false);
    }
  });
});
