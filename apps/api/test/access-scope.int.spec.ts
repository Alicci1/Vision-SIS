// What counts when a permission is checked (Access.can), read from the database on every check. A check with no scope
// is institution-wide: only an institution assignment satisfies it. An institution assignment satisfies every scope; a
// campus assignment only that campus; an own assignment only the holder's own membership. Archived roles, keys and
// assignments never count, nor an assignment at an archived campus, nor a suspended membership. @RequirePermission
// runs after the sign-in and MFA checks.
import { Controller, Get, HttpCode, HttpStatus, Module } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccessModule } from '../src/platform/access/access.module';
import { Access } from '../src/platform/access/access.service';
import { RequirePermission } from '../src/platform/access/require-permission.decorator';
import type { ScopeType } from '../src/platform/access/scope';
import { AuthModule } from '../src/platform/auth/auth.module';
import { parseAccountId } from '../src/platform/ids';
import { bodyOf } from './helpers/app';
import {
  assignRole,
  createRole,
  FORBIDDEN,
  memberCtx,
  membershipIdOf,
  scopeAt,
  signedInWith,
  UNKNOWN_ID,
  type ScopeInput,
} from './helpers/access';
import {
  CCI_HOST,
  createMember,
  setMembershipStatus,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { MFA_REQUIRED, setMfaRequired } from './helpers/mfa';
import { createCampus, ctxFor } from './helpers/tenancy';

const PROBE_PATH = '/api/v1/probe/audit';
const KEY = 'platform.audit.read';

/** A route that needs platform.audit.read, which exists only for these tests. */
@Controller('probe')
class ProbeController {
  @Get('audit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('platform.audit.read')
  audit(): void {
    // Answers 204 once the guards let the request through.
  }
}

@Module({ imports: [AuthModule, AccessModule], controllers: [ProbeController] })
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
class ProbeModule {}

describe('what a permission check counts', () => {
  let fx: AuthFixture;
  let access: Access;
  let north: string;
  let south: string;

  beforeAll(async () => {
    fx = await startAuthFixture([ProbeModule]);
    access = fx.app.get(Access);
    north = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'North Campus');
    south = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'South Campus');
  });

  afterAll(async () => {
    await fx.close();
  });

  /** A new member of CCI holding a role with KEY at the scope, and the ids of the role and assignment. */
  async function holder(
    scope: ScopeInput,
  ): Promise<{ account: TestAccount; roleId: string; assignmentId: string }> {
    const account = await createMember(fx, [fx.cci]);
    const roleId = await createRole(fx, fx.cci, { permissions: [KEY] });
    const assignmentId = await assignRole(fx, { institution: fx.cci, account, roleId, scope });
    return { account, roleId, assignmentId };
  }

  async function can(account: TestAccount, type?: ScopeType, id = UNKNOWN_ID): Promise<boolean> {
    const scope = type === undefined ? undefined : scopeAt(type, id);
    return access.can(memberCtx(account, fx.cci), KEY, scope);
  }

  it('lets an institution assignment satisfy a check at every scope', async () => {
    const { account } = await holder({ type: 'institution' });
    expect(await can(account)).toBe(true);
    for (const type of ['institution', 'campus', 'department', 'program', 'own'] as const) {
      expect(await can(account, type, north)).toBe(true);
    }
    expect(await access.can(memberCtx(account, fx.cci), 'platform.role.manage')).toBe(false);
  });

  it('lets a campus assignment satisfy only a check at that campus', async () => {
    const { account } = await holder({ type: 'campus', campusId: north });
    expect(await can(account, 'campus', north)).toBe(true);
    expect(await can(account, 'campus', north.toUpperCase())).toBe(true);
    expect(await can(account, 'campus', south)).toBe(false);
    expect(await can(account)).toBe(false);
    expect(await can(account, 'institution', fx.cci.id)).toBe(false);
    expect(await can(account, 'department', north)).toBe(false);
    expect(await can(account, 'program', north)).toBe(false);
    expect(await can(account, 'own', north)).toBe(false);
  });

  it("lets an own assignment satisfy only a check of the holder's own membership", async () => {
    const { account } = await holder({ type: 'own' });
    const own = await membershipIdOf(fx, account, fx.cci);
    const other = await membershipIdOf(fx, await createMember(fx, [fx.cci]), fx.cci);
    expect(await can(account, 'own', own)).toBe(true);
    expect(await can(account, 'own', other)).toBe(false);
    expect(await can(account)).toBe(false);
    expect(await can(account, 'campus', own)).toBe(false);
  });

  it('does not count an archived assignment, role or key', async () => {
    const byAssignment = await holder({ type: 'institution' });
    const byRole = await holder({ type: 'institution' });
    const byKey = await holder({ type: 'institution' });
    const archivedAt = fx.clock.now();
    await fx.tenantDb.run(ctxFor(fx.cci), async (trx) => {
      await trx
        .updateTable('platform.role_assignment')
        .set({ archived_at: archivedAt })
        .where('id', '=', byAssignment.assignmentId)
        .execute();
      await trx
        .updateTable('platform.role')
        .set({ archived_at: archivedAt })
        .where('id', '=', byRole.roleId)
        .execute();
      await trx
        .updateTable('platform.role_permission')
        .set({ archived_at: archivedAt })
        .where('role_id', '=', byKey.roleId)
        .execute();
    });
    for (const { account } of [byAssignment, byRole, byKey]) {
      expect(await can(account)).toBe(false);
      expect(await can(account, 'campus', north)).toBe(false);
    }
  });

  it('does not count an assignment at a campus once the campus is archived', async () => {
    const east = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'East Campus');
    const { account } = await holder({ type: 'campus', campusId: east });
    expect(await can(account, 'campus', east)).toBe(true);
    await fx.tenantDb.run(ctxFor(fx.cci), async (trx) => {
      await trx
        .updateTable('platform.campus')
        .set({ archived_at: fx.clock.now() })
        .where('id', '=', east)
        .execute();
    });
    expect(await can(account, 'campus', east)).toBe(false);
  });

  it('does not count the roles of a suspended membership', async () => {
    const { account } = await holder({ type: 'institution' });
    expect(await can(account)).toBe(true);
    await setMembershipStatus(fx, account, fx.cci, 'suspended');
    expect(await can(account)).toBe(false);
    await setMembershipStatus(fx, account, fx.cci, 'active');
    expect(await can(account)).toBe(true);
  });

  it('counts nothing for no account, for an account that is not a member, or at another school', async () => {
    const { account } = await holder({ type: 'institution' });
    expect(await access.can(ctxFor(fx.cci), KEY)).toBe(false);
    const stranger = parseAccountId(UNKNOWN_ID);
    expect(await access.can({ ...ctxFor(fx.cci), accountId: stranger }, KEY)).toBe(false);
    expect(await access.can(memberCtx(account, fx.oak), KEY)).toBe(false);
  });

  it('reads the assignments again on every check', async () => {
    const account = await createMember(fx, [fx.cci]);
    expect(await can(account)).toBe(false);
    const roleId = await createRole(fx, fx.cci, { permissions: [KEY] });
    await assignRole(fx, { institution: fx.cci, account, roleId });
    expect(await can(account)).toBe(true);
  });

  describe('RequirePermission', () => {
    it('lets a caller with the key institution-wide through', async () => {
      const { cookie } = await signedInWith(fx, {
        institution: fx.cci,
        host: CCI_HOST,
        permissions: [KEY],
      });
      await fx.api.get(PROBE_PATH).set('Host', CCI_HOST).set('Cookie', cookie).expect(204);
    });

    it('answers 403 to a caller who holds the key at a campus only', async () => {
      const { account } = await holder({ type: 'campus', campusId: north });
      const cookie = await signIn(fx.api, CCI_HOST, account);
      await fx.api
        .get(PROBE_PATH)
        .set('Host', CCI_HOST)
        .set('Cookie', cookie)
        .expect(403)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(FORBIDDEN);
        });
    });

    it('answers 401 without a session, and 403 mfa_required before the session passes MFA', async () => {
      await fx.api
        .get(PROBE_PATH)
        .set('Host', CCI_HOST)
        .expect(401)
        .expect((r) => {
          expect(bodyOf(r)).toEqual({ error: 'unauthorized', message: 'Unauthorized' });
        });
      const { account } = await holder({ type: 'institution' });
      await setMfaRequired(fx, account, fx.cci);
      const cookie = await signIn(fx.api, CCI_HOST, account);
      await fx.api
        .get(PROBE_PATH)
        .set('Host', CCI_HOST)
        .set('Cookie', cookie)
        .expect(403)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(MFA_REQUIRED);
        });
    });
  });
});
