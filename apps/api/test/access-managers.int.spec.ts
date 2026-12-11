// A school must always keep someone who can manage its roles: a member whose active membership holds
// platform.role.manage institution-wide through a live role. A change that would leave nobody (taking the key from a
// role, archiving a role, archiving an assignment) is refused with 409 last_role_manager and changes nothing. Such
// changes take a lock on the school's roles first, so two at once cannot each remove the other's manager.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Access } from '../src/platform/access/access.service';
import type { PermissionKey } from '../src/platform/access/permissions';
import { RoleAssignmentService } from '../src/platform/access/role-assignment.service';
import type { Outcome } from '../src/platform/access/role-outcome';
import { RoleService } from '../src/platform/access/role.service';
import type { RequestContext } from '../src/platform/db/types';
import type { RoleAssignmentId, RoleId } from '../src/platform/ids';
import { bodyOf } from './helpers/app';
import {
  assignmentListSchema,
  assignRole,
  createRole,
  memberCtx,
  roleApi,
  roleListSchema,
  type RoleApi,
  type ScopeInput,
} from './helpers/access';
import {
  createMember,
  setMembershipStatus,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { createCampus, ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

const MANAGE = 'platform.role.manage';
/** Four managers who step down at once, one change each, every kind of change among them. */
const RACING_REMOVALS = ['assignment', 'role', 'key', 'assignment'] as const;
const RACE_ROUNDS = 3;
const LAST_ROLE_MANAGER = {
  error: 'last_role_manager',
  message:
    'This change would leave nobody at this institution who can manage roles. Give another member platform.role.manage first.',
};

/** A school of its own for each test, so that the managers a test counts are its own. */
interface School {
  readonly institution: TestInstitution;
  readonly host: string;
}

/** A member holding a role of their own, signed in, with the role routes at their school. */
interface Holder {
  readonly account: TestAccount;
  readonly roleId: RoleId;
  readonly assignmentId: RoleAssignmentId;
  readonly api: RoleApi;
}

/** A change that could remove a manager: to the holder's role or assignment, made by the context's account. */
type Removal = (ctx: RequestContext, holder: Holder) => Promise<Outcome<unknown>>;

describe('the last role manager', () => {
  let fx: AuthFixture;
  let access: Access;
  let removals: Readonly<Record<'key' | 'role' | 'assignment', Removal>>;

  beforeAll(async () => {
    fx = await startAuthFixture();
    access = fx.app.get(Access);
    const roles = fx.app.get(RoleService);
    const assignments = fx.app.get(RoleAssignmentService);
    removals = {
      key: (ctx, holder) => roles.setPermissions(ctx, holder.roleId, []),
      role: (ctx, holder) => roles.archive(ctx, holder.roleId),
      assignment: (ctx, holder) => assignments.archive(ctx, holder.roleId, holder.assignmentId),
    };
  });

  afterAll(async () => {
    await fx.close();
  });

  async function newSchool(): Promise<School> {
    const institution = await seedInstitution(fx.systemDb);
    return { institution, host: `${institution.slug}.test.local` };
  }

  /** A new member of the school holding a new role with the keys at the scope (the whole school when absent). */
  async function holderAt(
    school: School,
    permissions: readonly PermissionKey[],
    scope?: ScopeInput,
  ): Promise<Holder> {
    const { institution } = school;
    const account = await createMember(fx, [institution]);
    const roleId = await createRole(fx, institution, { permissions });
    const assignmentId = await assignRole(fx, { institution, account, roleId, scope });
    const cookie = await signIn(fx.api, school.host, account);
    return { account, roleId, assignmentId, api: roleApi(fx.api, school.host, cookie) };
  }

  /** How many of the holders can manage roles at the school now. */
  async function managersAmong(school: School, holders: readonly Holder[]): Promise<number> {
    const can = await Promise.all(
      holders.map((holder) => access.can(memberCtx(holder.account, school.institution), MANAGE)),
    );
    return can.filter(Boolean).length;
  }

  it('refuses each change that would remove the last manager, and changes nothing', async () => {
    const school = await newSchool();
    const sole = await holderAt(school, [MANAGE, 'platform.audit.read']);
    // Neither a holder at a campus nor a suspended holder can manage roles, so neither is a manager.
    const campusId = await createCampus(fx.tenantDb, ctxFor(school.institution), 'Campus');
    await holderAt(school, [MANAGE], { type: 'campus', campusId });
    const suspended = await holderAt(school, [MANAGE]);
    await setMembershipStatus(fx, suspended.account, school.institution, 'suspended');
    const refused = [
      sole.api.setPermissions(sole.roleId, { permissions: ['platform.audit.read'] }),
      sole.api.archive(sole.roleId),
      sole.api.archiveAssignment(sole.roleId, sole.assignmentId),
    ];
    for (const response of refused) {
      await response.expect(409).expect((r) => {
        expect(bodyOf(r)).toEqual(LAST_ROLE_MANAGER);
      });
    }
    const roles = roleListSchema.parse(bodyOf(await sole.api.list().expect(200))).roles;
    expect(roles.find((role) => role.id === sole.roleId)?.permissions).toEqual([
      'platform.audit.read',
      MANAGE,
    ]);
    const listed = await sole.api.assignments(sole.roleId).expect(200);
    expect(assignmentListSchema.parse(bodyOf(listed)).assignments.map((a) => a.id)).toEqual([
      sole.assignmentId,
    ]);
    // A change that keeps the manager is allowed.
    await sole.api.setPermissions(sole.roleId, { permissions: [MANAGE] }).expect(200);
  });

  it('lets the last manager step down once another member manages roles too', async () => {
    const school = await newSchool();
    const first = await holderAt(school, [MANAGE]);
    await first.api.archiveAssignment(first.roleId, first.assignmentId).expect(409);
    const second = await holderAt(school, [MANAGE]);
    await first.api.archiveAssignment(first.roleId, first.assignmentId).expect(204);
    await first.api.list().expect(403);
    await second.api.list().expect(200);
  });

  it('allows each kind of change while another manager is left', async () => {
    const school = await newSchool();
    const [first, second, third, fourth] = [
      await holderAt(school, [MANAGE]),
      await holderAt(school, [MANAGE]),
      await holderAt(school, [MANAGE]),
      await holderAt(school, [MANAGE]),
    ];
    await first.api.setPermissions(second.roleId, { permissions: [] }).expect(200);
    await first.api.archive(third.roleId).expect(204);
    await first.api.archiveAssignment(fourth.roleId, fourth.assignmentId).expect(204);
    expect(await managersAmong(school, [first, second, third, fourth])).toBe(1);
    await first.api.archive(first.roleId).expect(409);
  });

  it('lets managers stepping down at once through one at a time, refusing the last, so one is left', async () => {
    // Whether a race shows is a matter of timing, so it is run in several schools.
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const school = await newSchool();
      const racers = await Promise.all(
        RACING_REMOVALS.map(async (kind) => ({ kind, holder: await holderAt(school, [MANAGE]) })),
      );
      const outcomes = await Promise.all(
        racers.map(({ kind, holder }) =>
          removals[kind](memberCtx(holder.account, school.institution), holder),
        ),
      );
      const results = outcomes.map((outcome) => (outcome.ok ? 'done' : outcome.refusal)).sort();
      expect(results).toEqual(['done', 'done', 'done', 'last_role_manager']);
      const holders = racers.map(({ holder }) => holder);
      expect(await managersAmong(school, holders)).toBe(1);
    }
  });
});
