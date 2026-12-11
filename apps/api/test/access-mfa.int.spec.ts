// Roles decide whether a session must pass multi-factor sign-in: it must when any live role the member holds through a
// live assignment requires it (or when the account confirmed an enrolment, as before). The rule is read on every
// request, so a change to a member's roles applies to their open sessions at once. me lists the keys the caller holds.
// An assignment at an archived campus counts for neither. The starter roles a school begins with, created once however
// often the seed runs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PERMISSIONS } from '../src/platform/access/permissions';
import { seedStarterRoles } from '../src/platform/access/starter-roles';
import { bodyOf } from './helpers/app';
import type { RoleId } from '../src/platform/ids';
import {
  assignRole,
  createRole,
  membershipIdOf,
  roleApi,
  signedInWith,
  type RoleApi,
  type RoleInput,
  type ScopeInput,
} from './helpers/access';
import {
  CCI_HOST,
  createMember,
  getMe,
  postSignIn,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { query } from './helpers/db';
import { MFA_REQUIRED } from './helpers/mfa';
import { createCampus, ctxFor, seedInstitution } from './helpers/tenancy';

const PHASE_0_KEYS = [
  'platform.institution.manage',
  'platform.campus.manage',
  'platform.role.manage',
  'platform.custom_field.manage',
  'platform.integration.manage',
  'platform.audit.read',
  'platform.file.read',
  'platform.file.write',
];
const STARTER_ROLES = [
  { name: 'Institution administrator', requiresMfa: true, permissions: [...PHASE_0_KEYS].sort() },
  { name: 'Registrar', requiresMfa: true, permissions: [] },
  { name: 'Business office', requiresMfa: true, permissions: [] },
  { name: 'Program director', requiresMfa: true, permissions: [] },
  { name: 'Instructor', requiresMfa: true, permissions: [] },
  { name: 'Student', requiresMfa: false, permissions: [] },
];
const meSchema = z.object({ permissions: z.array(z.string()) });
const signInSchema = z.strictObject({ mfaRequired: z.boolean() });
const starterRowsSchema = z.array(
  z.object({ name: z.string(), requiresMfa: z.boolean(), permissions: z.array(z.string()) }),
);

describe('roles and multi-factor sign-in', () => {
  let fx: AuthFixture;
  let manager: RoleApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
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

  /** Gives the CCI member a new role made from the input, at the scope (the whole institution when absent). */
  async function holds(
    account: TestAccount,
    input: RoleInput,
    scope?: ScopeInput,
  ): Promise<RoleId> {
    const roleId = await createRole(fx, fx.cci, input);
    await assignRole(fx, { institution: fx.cci, account, roleId, scope });
    return roleId;
  }

  /** The keys me lists for the session. */
  async function keysOf(cookie: string): Promise<string[]> {
    return meSchema.parse(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(200))).permissions;
  }

  async function expectMfaRequired(cookie: string): Promise<void> {
    await getMe(fx.api, CCI_HOST, cookie)
      .expect(403)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_REQUIRED);
      });
  }

  it('asks an open session for MFA as soon as a role that requires it is assigned', async () => {
    const bea = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, bea);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    const roleId = await createRole(fx, fx.cci, { requiresMfa: true });
    const membershipId = await membershipIdOf(fx, bea, fx.cci);
    await manager.assign(roleId, { membershipId, scope: { type: 'institution' } }).expect(201);
    await expectMfaRequired(cookie);
    const signedIn = await postSignIn(fx.api, CCI_HOST, bea.email, bea.password).expect(200);
    expect(signInSchema.parse(bodyOf(signedIn))).toEqual({ mfaRequired: true });
  });

  it('asks when a role held at a campus or over own records requires it', async () => {
    const campusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'MFA Campus');
    for (const scope of [{ type: 'campus', campusId }, { type: 'own' }] as const) {
      const bea = await createMember(fx, [fx.cci]);
      const cookie = await signIn(fx.api, CCI_HOST, bea);
      await holds(bea, { requiresMfa: true }, scope);
      await expectMfaRequired(cookie);
    }
  });

  it('follows a role that comes to require MFA, and stops asking once it no longer does', async () => {
    const bea = await createMember(fx, [fx.cci]);
    const roleId = await holds(bea, {});
    const cookie = await signIn(fx.api, CCI_HOST, bea);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await manager.update(roleId, { requiresMfa: true }).expect(200);
    await expectMfaRequired(cookie);
    await manager.update(roleId, { requiresMfa: false }).expect(200);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('stops asking once the role or the assignment is archived', async () => {
    for (const archive of ['role', 'assignment'] as const) {
      const bea = await createMember(fx, [fx.cci]);
      const roleId = await createRole(fx, fx.cci, { requiresMfa: true });
      const membershipId = await membershipIdOf(fx, bea, fx.cci);
      const assigned = await manager
        .assign(roleId, { membershipId, scope: { type: 'institution' } })
        .expect(201);
      const assignmentId = z.object({ id: z.string() }).parse(bodyOf(assigned)).id;
      const cookie = await signIn(fx.api, CCI_HOST, bea);
      await expectMfaRequired(cookie);
      await (
        archive === 'role'
          ? manager.archive(roleId)
          : manager.archiveAssignment(roleId, assignmentId)
      ).expect(204);
      await getMe(fx.api, CCI_HOST, cookie).expect(200);
    }
  });

  it("does not ask for a role that does not require MFA, nor for another member's role", async () => {
    const bea = await createMember(fx, [fx.cci]);
    await holds(bea, { permissions: ['platform.file.read'] });
    await holds(await createMember(fx, [fx.cci]), { requiresMfa: true });
    const signedIn = await postSignIn(fx.api, CCI_HOST, bea.email, bea.password).expect(200);
    expect(signInSchema.parse(bodyOf(signedIn))).toEqual({ mfaRequired: false });
  });

  it('lists in me the keys the caller holds at any scope, sorted, each once, and only live ones', async () => {
    const campusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'Keys Campus');
    const bea = await createMember(fx, [fx.cci]);
    await holds(bea, { permissions: ['platform.file.write', 'platform.audit.read'] });
    await holds(
      bea,
      { permissions: ['platform.audit.read', 'platform.campus.manage'] },
      { type: 'campus', campusId },
    );
    await holds(bea, { permissions: ['platform.file.read'] }, { type: 'own' });
    const archivedRoleId = await holds(bea, { permissions: ['platform.role.manage'] });
    await manager.archive(archivedRoleId).expect(204);
    const cookie = await signIn(fx.api, CCI_HOST, bea);
    expect(await keysOf(cookie)).toEqual([
      'platform.audit.read',
      'platform.campus.manage',
      'platform.file.read',
      'platform.file.write',
    ]);
  });

  it('neither lists in me nor asks MFA for roles held at a campus once the campus is archived', async () => {
    const campusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'Closing Campus');
    const ada = await createMember(fx, [fx.cci]);
    await holds(ada, { permissions: ['platform.campus.manage'] }, { type: 'campus', campusId });
    const bea = await createMember(fx, [fx.cci]);
    await holds(bea, { requiresMfa: true }, { type: 'campus', campusId });
    const adaCookie = await signIn(fx.api, CCI_HOST, ada);
    const beaCookie = await signIn(fx.api, CCI_HOST, bea);
    expect(await keysOf(adaCookie)).toEqual(['platform.campus.manage']);
    await expectMfaRequired(beaCookie);
    await fx.tenantDb.run(ctxFor(fx.cci), async (trx) => {
      await trx
        .updateTable('platform.campus')
        .set({ archived_at: fx.clock.now() })
        .where('id', '=', campusId)
        .execute();
    });
    expect(await keysOf(adaCookie)).toEqual([]);
    await getMe(fx.api, CCI_HOST, beaCookie).expect(200);
    const signedIn = await postSignIn(fx.api, CCI_HOST, bea.email, bea.password).expect(200);
    expect(signInSchema.parse(bodyOf(signedIn))).toEqual({ mfaRequired: false });
  });

  it('dropped the membership column the role check replaces', async () => {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select count(*)::int as n from information_schema.columns
       where table_schema = 'platform' and table_name = 'membership' and column_name = 'mfa_required'`,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  describe('the starter roles', () => {
    /** The school's roles as the superuser reads them: name, MFA and live keys, in code-point order. */
    async function rolesOf(institutionId: string): Promise<z.infer<typeof starterRowsSchema>> {
      const { rows } = await query(
        fx.testDb.adminUrl,
        `select r.name, r.requires_mfa as "requiresMfa",
           array(select p.permission_key from platform.role_permission p
                 where p.role_id = r.id and p.archived_at is null order by p.permission_key collate "C") as permissions
         from platform.role r where r.institution_id = $1 order by r.name collate "C"`,
        [institutionId],
      );
      return starterRowsSchema.parse(rows);
    }

    it('defines the Phase 0 keys', () => {
      expect([...PERMISSIONS]).toEqual(PHASE_0_KEYS);
    });

    it("are the brief's roles and keys, created once however often the seed runs", async () => {
      const school = await seedInstitution(fx.systemDb);
      await fx.tenantDb.run(ctxFor(school), (trx) => seedStarterRoles(trx, school.id));
      // Code-point order, as the query sorts with collate "C".
      const expected = [...STARTER_ROLES].sort(
        (a, b) => Number(a.name > b.name) - Number(a.name < b.name),
      );
      expect(await rolesOf(school.id)).toEqual(expected);
      // A starter role the school archived is not brought back.
      await fx.tenantDb.run(ctxFor(school), async (trx) => {
        await trx
          .updateTable('platform.role')
          .set({ archived_at: fx.clock.now() })
          .where('name', '=', 'Registrar')
          .execute();
      });
      await fx.tenantDb.run(ctxFor(school), (trx) => seedStarterRoles(trx, school.id));
      expect(await rolesOf(school.id)).toEqual(expected);
      const { rows } = await query(
        fx.testDb.adminUrl,
        `select count(*)::int as n from audit.change_log where institution_id = $1 and action = 'insert'
           and table_name in ('platform.role', 'platform.role_permission')`,
        [school.id],
      );
      expect(rows).toEqual([{ n: STARTER_ROLES.length + PHASE_0_KEYS.length }]);
    });

    it('leaves alone a starter name the school already has in another case', async () => {
      const school = await seedInstitution(fx.systemDb);
      await createRole(fx, school, { name: 'REGISTRAR' });
      await fx.tenantDb.run(ctxFor(school), (trx) => seedStarterRoles(trx, school.id));
      expect((await rolesOf(school.id)).map((role) => role.name)).toEqual([
        'Business office',
        'Institution administrator',
        'Instructor',
        'Program director',
        'REGISTRAR',
        'Student',
      ]);
    });
  });
});
