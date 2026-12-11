// What an operator may do under a support grant. It holds an allow-list of keys institution-wide while the grant is
// live: every Phase 0 key but platform.role.manage and platform.institution.manage, the two that decide who may enter
// the school, and platform.integration.manage, whose credentials would outlast the grant. So it can neither change
// roles or assignments nor give, list or revoke grants, and the school can always revoke its grant. A grant is live
// from its start to its end, unrevoked, by the app's clock: one dated in the future counts for nothing yet. An operator
// is not a member, so it is never counted as a role manager.
import { randomUUID } from 'node:crypto';
import { Controller, Get, HttpCode, HttpStatus, Module } from '@nestjs/common';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AccessModule } from '../src/platform/access/access.module';
import { Access } from '../src/platform/access/access.service';
import { PERMISSIONS } from '../src/platform/access/permissions';
import { RequirePermission } from '../src/platform/access/require-permission.decorator';
import { operatorActor } from '../src/platform/actor';
import { AuthModule } from '../src/platform/auth/auth.module';
import { parseSessionEpoch } from '../src/platform/auth/session-epoch';
import { SessionService } from '../src/platform/auth/session.service';
import type { RequestContext } from '../src/platform/db/types';
import { parseSupportGrantId } from '../src/platform/ids';
import {
  assignRole,
  createRole,
  errorOf,
  FORBIDDEN,
  membershipIdOf,
  roleApi,
  scopeAt,
  signedInWith,
  type SignedInMember,
} from './helpers/access';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  getMe,
  postSignIn,
  SESSION_COOKIE,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import {
  asTableOwnerAt,
  createOperator,
  giveGrant,
  grantApi,
  HOUR_MS,
  OPERATOR_KEYS,
  signInOperator,
  UNAUTHORIZED,
  type GrantApi,
  type TestOperator,
} from './helpers/operator';
import { SIGN_IN_FAILED } from './helpers/sign-in';
import { seedInstitution } from './helpers/tenancy';

const MANAGE = 'platform.institution.manage';
const MANAGE_ROLES = 'platform.role.manage';
const CAMPUS = 'platform.campus.manage';
const INTEGRATIONS = 'platform.integration.manage';
const PROBE_PATH = '/api/v1/probe';
const archivedRowSchema = z.object({ archived: z.boolean() });
const epochSchema = z.object({ epoch: z.string() });

/** Routes that need platform.integration.manage and platform.campus.manage, which exist only for these tests. */
@Controller('probe')
class ProbeController {
  @Get('integration')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('platform.integration.manage')
  integration(): void {
    // Answers 204 once the guards let the request through.
  }

  @Get('campus')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('platform.campus.manage')
  campus(): void {
    // Answers 204 once the guards let the request through.
  }
}

@Module({ imports: [AuthModule, AccessModule], controllers: [ProbeController] })
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
class ProbeModule {}

describe('what an operator may do under a support grant', () => {
  let fx: AuthFixture;
  let cciAdmin: SignedInMember;
  let cciGrants: GrantApi;

  beforeAll(async () => {
    fx = await startAuthFixture([ProbeModule]);
    cciAdmin = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE, MANAGE_ROLES],
    });
    cciGrants = grantApi(fx.api, CCI_HOST, cciAdmin.cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  function operatorCtx(operator: TestOperator, grantId: string): RequestContext {
    return {
      institutionId: fx.cci.id,
      accountId: operator.id,
      actor: operatorActor(operator.id),
      supportGrantId: parseSupportGrantId(grantId),
    };
  }

  async function archivedOf(table: string, id: string): Promise<boolean> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select archived_at is not null as archived from ${table} where id = $1`,
      [id],
    );
    return archivedRowSchema.parse(rows[0]).archived;
  }

  it('holds exactly the operator keys, institution-wide and at every scope, only while the grant lasts', async () => {
    const operator = await createOperator(fx);
    const grant = await giveGrant(cciGrants, operator, 2);
    const access = fx.app.get(Access);
    const ctx = operatorCtx(operator, grant.id);
    const scopes = [
      undefined,
      scopeAt('institution', randomUUID()),
      scopeAt('campus', randomUUID()),
      scopeAt('own', randomUUID()),
    ];
    for (const key of PERMISSIONS) {
      for (const scope of scopes) {
        expect([key, await access.can(ctx, key, scope)]).toEqual([
          key,
          OPERATOR_KEYS.includes(key),
        ]);
      }
    }
    expect(await access.permissionsOf(ctx)).toEqual(OPERATOR_KEYS);
    await cciGrants.revoke(grant.id).expect(204);
    expect(await access.can(ctx, CAMPUS)).toBe(false);
    expect(await access.permissionsOf(ctx)).toEqual([]);
    // A context naming another operator's grant holds nothing either.
    const other = await giveGrant(cciGrants, await createOperator(fx), 2);
    expect(await access.can(operatorCtx(operator, other.id), CAMPUS)).toBe(false);
  });

  it('refuses an operator a route that needs platform.integration.manage', async () => {
    const probe = (path: string, cookie: string): Test =>
      fx.api.get(`${PROBE_PATH}/${path}`).set('Host', CCI_HOST).set('Cookie', cookie);
    // A member who holds the key passes the check, so the refusal below is the operator's missing key.
    const holder = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [INTEGRATIONS],
    });
    await probe('integration', holder.cookie).expect(204);
    const operator = await createOperator(fx);
    await giveGrant(cciGrants, operator, 2);
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    expect(errorOf(await probe('integration', cookie).expect(403))).toEqual(FORBIDDEN);
    await probe('campus', cookie).expect(204);
  });

  it("holds nothing from the grant's exact end by the app clock, whatever the session", async () => {
    const operator = await createOperator(fx);
    const grant = await giveGrant(cciGrants, operator, 1);
    const access = fx.app.get(Access);
    const ctx = operatorCtx(operator, grant.id);
    const end = new Date(grant.expiresAt).getTime();
    fx.clock.advance(end - 1 - fx.clock.now().getTime());
    expect(await access.can(ctx, CAMPUS)).toBe(true);
    fx.clock.advance(1);
    expect(await access.can(ctx, CAMPUS)).toBe(false);
    expect(await access.permissionsOf(ctx)).toEqual([]);
  });

  it('refuses an operator every role route and every grant route, and the school can still revoke the grant', async () => {
    const elm = await seedInstitution(fx.systemDb, { slug: 'elm' });
    const elmHost = 'elm.test.local';
    const admin = await signedInWith(fx, {
      institution: elm,
      host: elmHost,
      permissions: [MANAGE, MANAGE_ROLES],
    });
    const roleId = await createRole(fx, elm, { permissions: [MANAGE, MANAGE_ROLES] });
    const assignmentId = await assignRole(fx, { institution: elm, account: admin.account, roleId });
    const elmGrants = grantApi(fx.api, elmHost, admin.cookie);
    const operator = await createOperator(fx);
    const grant = await giveGrant(elmGrants, operator, 2);
    const cookie = await signInOperator(fx, elmHost, operator);
    const roles = roleApi(fx.api, elmHost, cookie);
    const grants = grantApi(fx.api, elmHost, cookie);
    const role = { name: 'Made under a grant', requiresMfa: false, permissions: [MANAGE] };
    const assignment = { accountId: operator.id, scope: { type: 'institution' } };
    for (const request of [
      roles.list(),
      roles.create(role),
      roles.update(roleId, { requiresMfa: false }),
      roles.setPermissions(roleId, { permissions: [MANAGE, MANAGE_ROLES, CAMPUS] }),
      roles.archive(roleId),
      roles.assignments(roleId),
      roles.assign(roleId, assignment),
      roles.archiveAssignment(roleId, assignmentId),
      grants.create({ operatorEmail: operator.email, hours: 72 }),
      grants.list(),
      grants.revoke(grant.id),
    ]) {
      expect(errorOf(await request.expect(403))).toEqual(FORBIDDEN);
    }
    expect(await archivedOf('platform.role', roleId)).toBe(false);
    expect(await archivedOf('platform.role_assignment', assignmentId)).toBe(false);
    // The school's administrator still revokes the grant, and the operator's session ends on its next request.
    await getMe(fx.api, elmHost, cookie).expect(200);
    await elmGrants.revoke(grant.id).expect(204);
    expect(bodyOf(await getMe(fx.api, elmHost, cookie).expect(401))).toEqual(UNAUTHORIZED);
  });

  it('is never counted as a role manager', async () => {
    const ash = await seedInstitution(fx.systemDb, { slug: 'ash' });
    const ashHost = 'ash.test.local';
    // The only member who may manage roles, through one assignment.
    const admin = await signedInWith(fx, {
      institution: ash,
      host: ashHost,
      permissions: [MANAGE],
    });
    const roleId = await createRole(fx, ash, { permissions: [MANAGE_ROLES] });
    const assignmentId = await assignRole(fx, { institution: ash, account: admin.account, roleId });
    const operator = await createOperator(fx);
    await giveGrant(grantApi(fx.api, ashHost, admin.cookie), operator, 2);
    await signInOperator(fx, ashHost, operator);
    // An operator with a live grant and an open session does not make the administrator's assignment the second one.
    const refused = await roleApi(fx.api, ashHost, admin.cookie)
      .archiveAssignment(roleId, assignmentId)
      .expect(409);
    expect(bodyOf(refused)).toMatchObject({ error: 'last_role_manager' });
  });

  it('counts a grant dated in the future for nothing until it starts', async () => {
    const operator = await createOperator(fx);
    const approver = await membershipIdOf(fx, cciAdmin.account, fx.cci);
    const start = new Date(fx.clock.now().getTime() + HOUR_MS);
    // Written as the table's owner: the API always dates a grant from its clock's now.
    const grantId = await asTableOwnerAt(fx, fx.cci, async (trx) => {
      const row = await trx
        .insertInto('platform.support_grant')
        .values({
          institution_id: fx.cci.id,
          operator_account_id: operator.id,
          approved_by_membership_id: approver,
          created_at: start,
          expires_at: new Date(start.getTime() + 2 * HOUR_MS),
        })
        .returning(['id', 'expires_at'])
        .executeTakeFirstOrThrow();
      return { id: parseSupportGrantId(row.id), expiresAt: row.expires_at };
    });
    const signIn = await postSignIn(fx.api, CCI_HOST, operator.email, operator.password).expect(
      401,
    );
    expect(bodyOf(signIn)).toEqual(SIGN_IN_FAILED);
    const ctx = operatorCtx(operator, grantId.id);
    expect(await fx.app.get(Access).can(ctx, CAMPUS)).toBe(false);
    // A session under the grant, as sign-in would start it once the grant is live, is refused until the grant starts.
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select session_epoch::text as epoch from platform.account where id = $1',
      [operator.id],
    );
    const token = await fx.app.get(SessionService).start({
      institutionId: fx.cci.id,
      accountId: operator.id,
      accountEpoch: parseSessionEpoch(epochSchema.parse(rows[0]).epoch),
      authMethod: 'password',
      mfaVerified: true,
      standing: { kind: 'operator', grant: grantId },
    });
    const cookie = `${SESSION_COOKIE}=${token}`;
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(401))).toEqual(UNAUTHORIZED);
    fx.clock.advance(start.getTime() - fx.clock.now().getTime());
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    expect(await fx.app.get(Access).can(ctx, CAMPUS)).toBe(true);
  });
});
