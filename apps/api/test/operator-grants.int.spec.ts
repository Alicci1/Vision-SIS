// Support grants: a school's administrator lets one operator account in, for 1 to 72 hours, and may take it back at
// any time. The routes need platform.institution.manage institution-wide, which an operator under a grant never holds,
// and a member's session besides: grants are the school's own to give and revoke. Nothing is deleted: revoking keeps
// the row.
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRole,
  createRole,
  errorOf,
  errorSummary,
  FORBIDDEN,
  membershipIdOf,
  signedInWith,
  UNKNOWN_ID,
  type SignedInMember,
} from './helpers/access';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  emailWithoutAccount,
  OAK_HOST,
  signIn,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { MFA_REQUIRED } from './helpers/mfa';
import {
  createOperator,
  giveGrant,
  grantApi,
  grantListSchema,
  grantOf,
  HOUR_MS,
  signInOperator,
  SUPPORT_GRANTS_PATH,
  tenantEntries,
  UNAUTHORIZED,
  type GrantApi,
} from './helpers/operator';
import { createCampus, ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

const MANAGE = 'platform.institution.manage';
const NOT_FOUND = { error: 'not_found', message: 'No such support grant at this institution.' };

describe('support grants', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** A member of the school, signed in at the host, who may manage the institution. */
  async function adminOf(institution: TestInstitution, host: string): Promise<SignedInMember> {
    return signedInWith(fx, { institution, host, permissions: [MANAGE] });
  }

  async function cciGrants(): Promise<GrantApi> {
    return grantApi(fx.api, CCI_HOST, (await adminOf(fx.cci, CCI_HOST)).cookie);
  }

  async function revokedAtOf(id: string): Promise<unknown> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select revoked_at as "revokedAt" from platform.support_grant where id = $1',
      [id],
    );
    return rows[0]?.['revokedAt'];
  }

  it('gives a grant for the hours asked from now by the app clock, approved by the caller', async () => {
    const admin = await adminOf(fx.cci, CCI_HOST);
    const operator = await createOperator(fx);
    const now = fx.clock.now();
    const response = await grantApi(fx.api, CCI_HOST, admin.cookie)
      // The email is matched as sign-in matches it: trimmed, ignoring case.
      .create({ operatorEmail: `  ${operator.email.toUpperCase()} `, hours: 5 })
      .expect(201);
    const grant = grantOf(response);
    expect(grant).toEqual({
      id: grant.id,
      operatorEmail: operator.email,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 5 * HOUR_MS).toISOString(),
      revokedAt: null,
      status: 'active',
    });
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select institution_id as "institutionId", operator_account_id as "operatorId",
         approved_by_membership_id as "approvedBy"
       from platform.support_grant where id = $1`,
      [grant.id],
    );
    expect(rows).toEqual([
      {
        institutionId: fx.cci.id,
        operatorId: operator.id,
        approvedBy: await membershipIdOf(fx, admin.account, fx.cci),
      },
    ]);
    expect(await tenantEntries(fx, 'platform.support_grant', grant.id)).toEqual([
      { action: 'insert', actor: `account:${admin.account.id}` },
    ]);
  });

  it.each([[0], [73], [1.5], ['2'], [-1], [null], [undefined]])(
    'refuses hours of %j',
    async (hours) => {
      const operator = await createOperator(fx);
      const response = await (
        await cciGrants()
      )
        .create({ operatorEmail: operator.email, hours })
        .expect(400);
      expect(errorSummary(response)).toEqual({ error: 'validation_failed', fields: ['hours'] });
    },
  );

  it('accepts 1 and 72 hours', async () => {
    const grants = await cciGrants();
    for (const hours of [1, 72]) {
      await giveGrant(grants, await createOperator(fx), hours);
    }
  });

  it("refuses an email that is not an active operator's", async () => {
    const grants = await cciGrants();
    const member = await createMember(fx, [fx.cci]);
    const disabled = await createOperator(fx, { status: 'disabled' });
    for (const operatorEmail of [member.email, emailWithoutAccount(), disabled.email]) {
      const response = await grants.create({ operatorEmail, hours: 1 }).expect(400);
      expect(errorSummary(response)).toEqual({
        error: 'operator_not_found',
        fields: ['operatorEmail'],
      });
    }
    for (const operatorEmail of ['', 'ada\u0000@example.test', `${'a'.repeat(250)}@x.test`, 7]) {
      const response = await grants.create({ operatorEmail, hours: 1 }).expect(400);
      expect(errorSummary(response)).toEqual({
        error: 'validation_failed',
        fields: ['operatorEmail'],
      });
    }
  });

  it('needs platform.institution.manage institution-wide', async () => {
    const roleManager = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    // The key at one campus only is not enough.
    const campusAdmin = await createMember(fx, [fx.cci]);
    const campusId = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'North campus');
    const roleId = await createRole(fx, fx.cci, { permissions: [MANAGE] });
    await assignRole(fx, {
      institution: fx.cci,
      account: campusAdmin,
      roleId,
      scope: { type: 'campus', campusId },
    });
    const operator = await createOperator(fx);
    for (const cookie of [roleManager.cookie, await signIn(fx.api, CCI_HOST, campusAdmin)]) {
      const grants = grantApi(fx.api, CCI_HOST, cookie);
      for (const request of [
        grants.create({ operatorEmail: operator.email, hours: 1 }),
        grants.list(),
        grants.revoke(UNKNOWN_ID),
      ]) {
        expect(bodyOf(await request.expect(403))).toEqual(FORBIDDEN);
      }
    }
    await fx.api.get(SUPPORT_GRANTS_PATH).set('Host', CCI_HOST).expect(401);
  });

  it('revokes a grant now, keeps the row, and answers the same when asked again', async () => {
    const grants = await cciGrants();
    const grant = await giveGrant(grants, await createOperator(fx), 4);
    const revokedAt = fx.clock.now();
    await grants.revoke(grant.id).expect(204);
    fx.clock.advance(60_000);
    await grants.revoke(grant.id).expect(204);
    expect(await revokedAtOf(grant.id)).toEqual(revokedAt);
    expect(
      (await tenantEntries(fx, 'platform.support_grant', grant.id)).map((e) => e.action),
    ).toEqual(['insert', 'update']);
  });

  it("answers 404 for another school's grant and an unknown one, and 400 for an id that is not a UUID", async () => {
    const oakGrant = await giveGrant(
      grantApi(fx.api, OAK_HOST, (await adminOf(fx.oak, OAK_HOST)).cookie),
      await createOperator(fx),
      2,
    );
    const grants = await cciGrants();
    for (const id of [oakGrant.id, UNKNOWN_ID]) {
      expect(bodyOf(await grants.revoke(id).expect(404))).toEqual(NOT_FOUND);
    }
    expect(await revokedAtOf(oakGrant.id)).toBeNull();
    expect(errorSummary(await grants.revoke('not-a-uuid').expect(400))).toEqual({
      error: 'validation_failed',
      fields: ['id'],
    });
  });

  it("lists the school's own grants with their status, newest first", async () => {
    const birch = await seedInstitution(fx.systemDb, { slug: 'birch' });
    const birchHost = 'birch.test.local';
    const grants = grantApi(fx.api, birchHost, (await adminOf(birch, birchHost)).cookie);
    const expiring = await giveGrant(grants, await createOperator(fx), 1);
    fx.clock.advance(60_000);
    const revoked = await giveGrant(grants, await createOperator(fx), 5);
    await grants.revoke(revoked.id).expect(204);
    fx.clock.advance(60_000);
    const active = await giveGrant(grants, await createOperator(fx), 3);
    // Another school's grant is never listed.
    await giveGrant(await cciGrants(), await createOperator(fx), 3);
    fx.clock.advance(HOUR_MS);
    const listed = grantListSchema.parse(bodyOf(await grants.list().expect(200))).grants;
    expect(listed.map((grant) => [grant.id, grant.status, grant.revokedAt !== null])).toEqual([
      [active.id, 'active', false],
      [revoked.id, 'revoked', true],
      [expiring.id, 'expired', false],
    ]);
  });

  it('refuses the grant routes to an operator under a grant, which does not hold the key', async () => {
    const operator = await createOperator(fx);
    const grant = await giveGrant(await cciGrants(), operator, 2);
    const ownGrants = grantApi(fx.api, CCI_HOST, await signInOperator(fx, CCI_HOST, operator));
    for (const request of [
      ownGrants.create({ operatorEmail: operator.email, hours: 72 }),
      ownGrants.list(),
      ownGrants.revoke(grant.id),
    ]) {
      expect(errorOf(await request.expect(403))).toEqual(FORBIDDEN);
    }
    expect(await revokedAtOf(grant.id)).toBeNull();
  });

  it('refuses the grant routes without a session, at own scope, and before the second factor', async () => {
    const operator = await createOperator(fx);
    const grant = await giveGrant(await cciGrants(), operator, 2);
    const routes = (grants: GrantApi): Test[] => [
      grants.create({ operatorEmail: operator.email, hours: 1 }),
      grants.list(),
      grants.revoke(grant.id),
    ];
    for (const request of routes(grantApi(fx.api, CCI_HOST, ''))) {
      expect(bodyOf(await request.expect(401))).toEqual(UNAUTHORIZED);
    }
    // The key over the member's own records only.
    const ownAdmin = await createMember(fx, [fx.cci]);
    const ownRole = await createRole(fx, fx.cci, { permissions: [MANAGE] });
    await assignRole(fx, {
      institution: fx.cci,
      account: ownAdmin,
      roleId: ownRole,
      scope: { type: 'own' },
    });
    for (const request of routes(
      grantApi(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, ownAdmin)),
    )) {
      expect(bodyOf(await request.expect(403))).toEqual(FORBIDDEN);
    }
    // The key institution-wide, through a role that asks for a second factor not yet given.
    const mfaAdmin = await createMember(fx, [fx.cci]);
    const mfaRole = await createRole(fx, fx.cci, { permissions: [MANAGE], requiresMfa: true });
    await assignRole(fx, { institution: fx.cci, account: mfaAdmin, roleId: mfaRole });
    for (const request of routes(
      grantApi(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, mfaAdmin)),
    )) {
      expect(bodyOf(await request.expect(403))).toEqual(MFA_REQUIRED);
    }
    expect(await revokedAtOf(grant.id)).toBeNull();
  });
});
