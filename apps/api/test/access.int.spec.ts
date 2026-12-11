// Permissions: a school's roles are sets of permission keys, and a member holds a role at a scope. A route that needs
// a key answers 403 to a signed-in caller without it. A campus-scoped grant counts for that campus only. A school copies
// a starter role, changes its keys and assigns it. Keys the code does not define are refused, and a role, member or
// campus of one school can never be linked to another school's rows, by the API or in the database.
// More: access-roles (role routes), access-role-names (role names), access-assignments (assignment routes),
// access-scope (what counts and where), access-mfa (roles that require multi-factor sign-in, me, the starter roles),
// access-managers (the last role manager), access-database (what the database refuses the app role). The scope rules
// alone: access-scope.spec.
import { sql, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Access } from '../src/platform/access/access.service';
import { seedStarterRoles } from '../src/platform/access/starter-roles';
import { parseCampusId } from '../src/platform/ids';
import { bodyOf } from './helpers/app';
import {
  assignRole,
  createRole,
  errorSummary,
  FORBIDDEN,
  memberCtx,
  membershipIdOf,
  memberWith,
  roleApi,
  roleListSchema,
  roleOf,
  signedInWith,
  type RoleApi,
} from './helpers/access';
import {
  CCI_HOST,
  createMember,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { createCampus, ctxFor } from './helpers/tenancy';

describe('permissions', () => {
  let fx: AuthFixture;
  let access: Access;
  let manager: RoleApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    access = fx.app.get(Access);
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    manager = roleApi(fx.api, CCI_HOST, signedIn.cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  it('answers 403 to a caller without the key', async () => {
    const { cookie } = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.audit.read'],
    });
    await roleApi(fx.api, CCI_HOST, cookie)
      .list()
      .expect(403)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(FORBIDDEN);
      });
  });

  it('answers 200 to a caller with the key', async () => {
    const response = await manager.list().expect(200);
    expect(roleListSchema.parse(bodyOf(response)).roles.length).toBeGreaterThan(0);
  });

  it('counts a campus-scoped assignment for that campus and not for another', async () => {
    const ctx = ctxFor(fx.cci);
    const north = parseCampusId(await createCampus(fx.tenantDb, ctx, 'North Campus'));
    const south = parseCampusId(await createCampus(fx.tenantDb, ctx, 'South Campus'));
    const ada = await createMember(fx, [fx.cci]);
    const roleId = await createRole(fx, fx.cci, { permissions: ['platform.campus.manage'] });
    await assignRole(fx, {
      institution: fx.cci,
      account: ada,
      roleId,
      scope: { type: 'campus', campusId: north },
    });
    const adaCtx = memberCtx(ada, fx.cci);
    expect(await access.can(adaCtx, 'platform.campus.manage', { type: 'campus', id: north })).toBe(
      true,
    );
    expect(await access.can(adaCtx, 'platform.campus.manage', { type: 'campus', id: south })).toBe(
      false,
    );
  });

  it('lets a school copy a starter role, change its keys and assign it', async () => {
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) => seedStarterRoles(trx, fx.cci.id));
    const listed = roleListSchema.parse(bodyOf(await manager.list().expect(200))).roles;
    const registrar = listed.find((role) => role.name === 'Registrar');
    expect(registrar).toMatchObject({ requiresMfa: true, permissions: [] });
    const copy = roleOf(
      await manager.create({ name: 'Records office', copyFromRoleId: registrar?.id }).expect(201),
    );
    expect(copy).toMatchObject({ name: 'Records office', requiresMfa: true, permissions: [] });
    const changed = roleOf(
      await manager
        .setPermissions(copy.id, { permissions: ['platform.file.write', 'platform.file.read'] })
        .expect(200),
    );
    expect(changed.permissions).toEqual(['platform.file.read', 'platform.file.write']);
    const bea = await createMember(fx, [fx.cci]);
    const membershipId = await membershipIdOf(fx, bea, fx.cci);
    await manager.assign(copy.id, { membershipId, scope: { type: 'institution' } }).expect(201);
    expect(await access.can(memberCtx(bea, fx.cci), 'platform.file.write')).toBe(true);
    expect(await access.can(memberCtx(bea, fx.cci), 'platform.role.manage')).toBe(false);
  });

  it('refuses a key that is not in PERMISSIONS with 400', async () => {
    const created = await manager
      .create({
        name: 'Unknown keys',
        requiresMfa: false,
        permissions: ['platform.nothing.manage'],
      })
      .expect(400);
    expect(errorSummary(created)).toEqual({ error: 'validation_failed', fields: ['permissions'] });
    const roleId = await createRole(fx, fx.cci);
    const set = await manager
      .setPermissions(roleId, { permissions: ['platform.role.manage', 'student.grade.erase'] })
      .expect(400);
    expect(errorSummary(set)).toEqual({ error: 'validation_failed', fields: ['permissions'] });
  });

  describe('a role of one institution', () => {
    let oakRoleId: string;
    let oakMember: TestAccount;

    beforeAll(async () => {
      oakRoleId = await createRole(fx, fx.oak, { permissions: ['platform.role.manage'] });
      oakMember = await createMember(fx, [fx.oak]);
    });

    it('cannot be assigned in another, through the API', async () => {
      const bea = await createMember(fx, [fx.cci]);
      const membershipId = await membershipIdOf(fx, bea, fx.cci);
      await manager.assign(oakRoleId, { membershipId, scope: { type: 'institution' } }).expect(404);
      const cciRoleId = await createRole(fx, fx.cci);
      const oakMembershipId = await membershipIdOf(fx, oakMember, fx.oak);
      await manager
        .assign(cciRoleId, { membershipId: oakMembershipId, scope: { type: 'institution' } })
        .expect(404);
      expect(await access.can(memberCtx(bea, fx.cci), 'platform.role.manage')).toBe(false);
    });

    it('cannot be linked to rows of another, even by the owner in raw SQL', async () => {
      const bea = await memberWith(fx, fx.cci, []);
      const membershipId = await membershipIdOf(fx, bea, fx.cci);
      const cciRoleId = await createRole(fx, fx.cci);
      const oakMembershipId = await membershipIdOf(fx, oakMember, fx.oak);
      const cciCampusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'CCI Link Campus');
      const oakCampusId = await createCampus(fx.tenantDb, ctxFor(fx.oak), 'Oak Link Campus');
      const asOwner = (statement: RawBuilder<unknown>): Promise<void> =>
        fx.superuserTenantDb.run(ctxFor(fx.cci), async (trx) => {
          await sql`set local role visionsis_migrator`.execute(trx);
          await statement.execute(trx);
        });
      const assignment = (row: {
        membership: string;
        role: string;
        campus?: string;
      }): RawBuilder<unknown> => sql`insert into platform.role_assignment
          (institution_id, membership_id, role_id, scope_type, campus_id)
        values (${fx.cci.id}, ${row.membership}, ${row.role},
          ${row.campus === undefined ? 'institution' : 'campus'}, ${row.campus ?? null})`;
      // Oak's role holds platform.role.manage alone, so this key is new to it: a refusal is the link's, not the
      // live-key index's.
      const key = (role: string): RawBuilder<unknown> => sql`insert into platform.role_permission
          (institution_id, role_id, permission_key)
        values (${fx.cci.id}, ${role}, 'platform.audit.read')`;
      await expect(
        asOwner(assignment({ membership: membershipId, role: oakRoleId })),
      ).rejects.toThrow(/role_assignment_of_role/);
      await expect(
        asOwner(assignment({ membership: oakMembershipId, role: cciRoleId })),
      ).rejects.toThrow(/role_assignment_of_member/);
      await expect(
        asOwner(assignment({ membership: membershipId, role: cciRoleId, campus: oakCampusId })),
      ).rejects.toThrow(/role_assignment_in_campus/);
      await expect(asOwner(key(oakRoleId))).rejects.toThrow(/role_permission_of_role/);
      // The same statements with rows of the school are accepted, so the refusals above are the links'.
      await expect(
        asOwner(assignment({ membership: membershipId, role: cciRoleId })),
      ).resolves.toBeUndefined();
      await expect(
        asOwner(assignment({ membership: membershipId, role: cciRoleId, campus: cciCampusId })),
      ).resolves.toBeUndefined();
      await expect(asOwner(key(cciRoleId))).resolves.toBeUndefined();
    });
  });
});
