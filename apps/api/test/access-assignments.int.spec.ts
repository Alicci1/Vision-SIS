// Assigning roles through /api/v1/roles/:id/assignments: a member of the school holds the role institution-wide, at
// one of the school's campuses, or over their own records. Department and program scopes are refused until their
// tables exist, by the API and by the database. An assignment is archived, never deleted.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './helpers/app';
import {
  assignmentListSchema,
  assignmentSchema,
  createRole,
  errorOf,
  errorSummary,
  membershipIdOf,
  roleApi,
  signedInWith,
  UNKNOWN_ID,
  type RoleApi,
} from './helpers/access';
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, createMember, startAuthFixture, type AuthFixture } from './helpers/auth';
import { createCampus, ctxFor } from './helpers/tenancy';

describe('role assignments', () => {
  let fx: AuthFixture;
  let manager: RoleApi;
  let managerActor: string;
  let campusId: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    manager = roleApi(fx.api, CCI_HOST, signedIn.cookie);
    managerActor = `account:${signedIn.account.id}`;
    campusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'North Campus');
  });

  afterAll(async () => {
    await fx.close();
  });

  /** A new member of CCI and their membership id. */
  async function newMembership(): Promise<string> {
    return membershipIdOf(fx, await createMember(fx, [fx.cci]), fx.cci);
  }

  it('assigns at the institution, at a campus and over own records, and lists the live assignments', async () => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const scopes = [{ type: 'institution' }, { type: 'campus', id: campusId }, { type: 'own' }];
    const created = [];
    for (const scope of scopes) {
      const response = await manager.assign(roleId, { membershipId, scope }).expect(201);
      const assignment = assignmentSchema.parse(bodyOf(response));
      expect(assignment).toEqual({ id: assignment.id, roleId, membershipId, scope });
      created.push(assignment);
    }
    const listed = assignmentListSchema.parse(
      bodyOf(await manager.assignments(roleId).expect(200)),
    );
    expect(listed.assignments).toEqual(expect.arrayContaining(created));
    expect(listed.assignments).toHaveLength(created.length);
    const [first] = created;
    const changes = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.role_assignment',
      first?.id ?? '',
    );
    expect(changes.map((change) => [change.action, change.actor])).toEqual([
      ['insert', managerActor],
    ]);
  });

  it('archives an assignment, keeping the row, after which it is no longer listed', async () => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const assignment = assignmentSchema.parse(
      bodyOf(
        await manager.assign(roleId, { membershipId, scope: { type: 'institution' } }).expect(201),
      ),
    );
    await manager.archiveAssignment(roleId, assignment.id).expect(204);
    const listed = assignmentListSchema.parse(
      bodyOf(await manager.assignments(roleId).expect(200)),
    );
    expect(listed.assignments).toEqual([]);
    await manager.archiveAssignment(roleId, assignment.id).expect(404);
    const changes = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.role_assignment',
      assignment.id,
    );
    expect(changes.map((change) => [change.action, change.actor])).toEqual([
      ['insert', managerActor],
      ['update', managerActor],
    ]);
    // Assigned again after the archive: a new live assignment.
    await manager.assign(roleId, { membershipId, scope: { type: 'institution' } }).expect(201);
  });

  it('answers 404 for an assignment of another role', async () => {
    const roleId = await createRole(fx, fx.cci);
    const otherRoleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const assignment = assignmentSchema.parse(
      bodyOf(
        await manager.assign(roleId, { membershipId, scope: { type: 'institution' } }).expect(201),
      ),
    );
    await manager.archiveAssignment(otherRoleId, assignment.id).expect(404);
    await manager.archiveAssignment(roleId, UNKNOWN_ID).expect(404);
  });

  it('refuses the same live assignment twice with 409', async () => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    for (const scope of [
      { type: 'institution' },
      { type: 'campus', id: campusId },
      { type: 'own' },
    ]) {
      await manager.assign(roleId, { membershipId, scope }).expect(201);
      const error = errorOf(await manager.assign(roleId, { membershipId, scope }).expect(409));
      expect(error.error).toBe('assignment_exists');
    }
  });

  it.each(['department', 'program'])(
    'refuses a %s scope with 400 scope_not_available',
    async (type) => {
      const roleId = await createRole(fx, fx.cci);
      const membershipId = await newMembership();
      const refused = await manager
        .assign(roleId, { membershipId, scope: { type, id: UNKNOWN_ID } })
        .expect(400);
      expect(errorSummary(refused)).toEqual({
        error: 'scope_not_available',
        fields: ['scope.type'],
      });
    },
  );

  it.each(['department', 'program'])('refuses a %s scope in the database too', async (type) => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    await expect(
      fx.superuserTenantDb.run(ctxFor(fx.cci), async (trx) => {
        await sql`set local role visionsis_migrator`.execute(trx);
        await sql`insert into platform.role_assignment (institution_id, membership_id, role_id, scope_type)
          values (${fx.cci.id}, ${membershipId}, ${roleId}, ${type})`.execute(trx);
      }),
    ).rejects.toThrow(/role_assignment_scope_type_available/);
  });

  it('refuses a campus id on any scope but a campus one, and a campus scope without it, in the database', async () => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const insert = (scopeType: string, campus: string | null): Promise<void> =>
      fx.superuserTenantDb.run(ctxFor(fx.cci), async (trx) => {
        await sql`set local role visionsis_migrator`.execute(trx);
        await sql`insert into platform.role_assignment (institution_id, membership_id, role_id, scope_type, campus_id)
          values (${fx.cci.id}, ${membershipId}, ${roleId}, ${scopeType}, ${campus})`.execute(trx);
      });
    await expect(insert('campus', null)).rejects.toThrow(/role_assignment_campus_scope/);
    await expect(insert('institution', campusId)).rejects.toThrow(/role_assignment_campus_scope/);
    await expect(insert('own', campusId)).rejects.toThrow(/role_assignment_campus_scope/);
  });

  it.each([
    ['a campus scope without an id', { type: 'campus' }, 'scope.id'],
    ['an institution scope with an id', { type: 'institution', id: UNKNOWN_ID }, 'scope.id'],
    ['an own scope with an id', { type: 'own', id: UNKNOWN_ID }, 'scope.id'],
    ['a campus id that is not a UUID', { type: 'campus', id: 'north' }, 'scope.id'],
    ['an unknown scope type', { type: 'galaxy' }, 'scope.type'],
    ['an unknown scope property', { type: 'own', depth: 2 }, 'scope.depth'],
  ])('refuses %s with 400', async (_label, scope, field) => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const error = errorOf(await manager.assign(roleId, { membershipId, scope }).expect(400));
    expect(error.error).toBe('validation_failed');
    expect(Object.keys(error.fields ?? {})).toContain(field);
  });

  it('refuses a membership id or a scope that is missing or not a UUID with 400', async () => {
    const roleId = await createRole(fx, fx.cci);
    for (const body of [
      { scope: { type: 'institution' } },
      { membershipId: 'ada', scope: { type: 'institution' } },
      { membershipId: UNKNOWN_ID },
      { membershipId: UNKNOWN_ID, scope: 'institution' },
    ]) {
      const error = errorOf(await manager.assign(roleId, body).expect(400));
      expect(error.error).toBe('validation_failed');
    }
  });

  it("answers 404 for a membership or campus that is unknown, another school's or archived", async () => {
    const roleId = await createRole(fx, fx.cci);
    const membershipId = await newMembership();
    const oakMembershipId = membershipIdOf(fx, await createMember(fx, [fx.oak]), fx.oak);
    const oakCampusId = await createCampus(fx.tenantDb, ctxFor(fx.oak), 'Oak Campus');
    const archivedCampusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'Old Campus');
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .updateTable('platform.campus')
        .set({ archived_at: fx.clock.now() })
        .where('id', '=', archivedCampusId)
        .execute(),
    );
    for (const otherMembership of [UNKNOWN_ID, await oakMembershipId]) {
      const refused = await manager
        .assign(roleId, { membershipId: otherMembership, scope: { type: 'institution' } })
        .expect(404);
      expect(errorSummary(refused)).toEqual({ error: 'not_found', fields: ['membershipId'] });
    }
    for (const otherCampus of [UNKNOWN_ID, oakCampusId, archivedCampusId]) {
      const refused = await manager
        .assign(roleId, { membershipId, scope: { type: 'campus', id: otherCampus } })
        .expect(404);
      expect(errorSummary(refused)).toEqual({ error: 'not_found', fields: ['scope.id'] });
    }
  });
});
