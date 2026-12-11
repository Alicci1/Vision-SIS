// An operator's session under a support grant. It is signed in with the operator's own password at the school's
// address, always needs a second factor, and records every change as operator:<id>. The grant is checked again on
// every request, so revoking it or reaching its end refuses the session at once. Single sign-on never starts one. What
// the operator may do under the grant: operator-permissions.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signedInWith } from './helpers/access';
import { bodyOf } from './helpers/app';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import {
  addMembership,
  CCI_HOST,
  cookieHeaderOf,
  getMe,
  OAK_HOST,
  postSignIn,
  postSignOut,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { codeAt, enroll, MFA_REQUIRED, postVerify } from './helpers/mfa';
import { MockOidcProvider } from './helpers/mock-oidc-provider';
import {
  addProvider,
  CCI_CLIENT,
  INSECURE_ISSUER_ENV,
  loginAs,
  OIDC_NO_ACCESS,
  signInThroughProvider,
} from './helpers/oidc';
import {
  createOperator,
  giveGrant,
  grantApi,
  HOUR_MS,
  OPERATOR_KEYS,
  setOperator,
  signInOperator,
  UNAUTHORIZED,
  type GrantApi,
  type GrantBody,
  type TestOperator,
} from './helpers/operator';
import { checksDuring, SIGN_IN_FAILED } from './helpers/sign-in';
import type { TestInstitution } from './helpers/tenancy';

const MANAGE = 'platform.institution.manage';

describe('an operator session under a support grant', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;
  let cciGrants: GrantApi;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: INSECURE_ISSUER_ENV });
    idp = await MockOidcProvider.start([CCI_CLIENT], fx.clock);
    await addProvider(fx, fx.cci, { issuer: idp.issuer, client: CCI_CLIENT });
    cciGrants = await adminGrants(fx.cci, CCI_HOST);
  });

  afterAll(async () => {
    try {
      await fx.close();
    } finally {
      await idp.close();
    }
  });

  async function adminGrants(institution: TestInstitution, host: string): Promise<GrantApi> {
    const admin = await signedInWith(fx, { institution, host, permissions: [MANAGE] });
    return grantApi(fx.api, host, admin.cookie);
  }

  /** A new operator with a grant at CCI of the hours, and the grant. */
  async function grantedOperator(
    hours = 2,
  ): Promise<{ readonly operator: TestOperator; readonly grant: GrantBody }> {
    const operator = await createOperator(fx);
    return { operator, grant: await giveGrant(cciGrants, operator, hours) };
  }

  it('asks an operator for a second factor whatever its roles, and lets it enrol first', async () => {
    const { operator } = await grantedOperator();
    const signedIn = await postSignIn(fx.api, CCI_HOST, operator.email, operator.password).expect(
      200,
    );
    expect(bodyOf(signedIn)).toEqual({ mfaRequired: true });
    const cookie = cookieHeaderOf(signedIn);
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(403))).toEqual(MFA_REQUIRED);
    const enrolment = await enroll(fx.api, CCI_HOST, cookie);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(enrolment.secret, fx.clock.now())).expect(
      204,
    );
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('shows in me the operator, its grant and exactly the keys an operator holds', async () => {
    const { operator, grant } = await grantedOperator();
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(200))).toEqual({
      account: { id: operator.id, email: operator.email },
      institution: { id: fx.cci.id, slug: 'cci', name: 'CCI' },
      permissions: OPERATOR_KEYS,
      supportGrant: { id: grant.id, expiresAt: grant.expiresAt },
    });
  });

  it('refuses an open session on its next request once the grant is revoked', async () => {
    const { operator, grant } = await grantedOperator();
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await cciGrants.revoke(grant.id).expect(204);
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(401))).toEqual(UNAUTHORIZED);
  });

  it('refuses an open session once the grant reaches its end by the app clock', async () => {
    const { operator } = await grantedOperator(1);
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    fx.clock.advance(HOUR_MS / 2);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    fx.clock.advance(HOUR_MS / 2);
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(401))).toEqual(UNAUTHORIZED);
  });

  it("serves an open session to the grant's last millisecond, and refuses it at the exact end", async () => {
    const { operator, grant } = await grantedOperator(1);
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    const end = new Date(grant.expiresAt).getTime();
    fx.clock.advance(end - 1 - fx.clock.now().getTime());
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    fx.clock.advance(1);
    expect(fx.clock.now().getTime()).toBe(end);
    expect(bodyOf(await getMe(fx.api, CCI_HOST, cookie).expect(401))).toEqual(UNAUTHORIZED);
  });

  it('does not let a grant at one school open another', async () => {
    const { operator } = await grantedOperator();
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    await getMe(fx.api, OAK_HOST, cookie).expect(401);
    await postSignIn(fx.api, OAK_HOST, operator.email, operator.password)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(SIGN_IN_FAILED);
      });
  });

  it('counts a right password without a grant as neither failure nor success, with one check', async () => {
    const operator = await createOperator(fx);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const checks = await checksDuring(fx, () =>
        postSignIn(fx.api, CCI_HOST, operator.email, operator.password).expect(401),
      );
      expect(checks).toBe(1);
    }
    // Six refusals locked nothing: with a grant, the same password signs in.
    await giveGrant(cciGrants, operator, 1);
    await signInOperator(fx, CCI_HOST, operator);
  });

  it('refuses the session once the account is no longer an operator', async () => {
    const { operator } = await grantedOperator();
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    await setOperator(fx, operator, false);
    await getMe(fx.api, CCI_HOST, cookie).expect(401);
  });

  it("records the operator's own second factor under operator:<id>", async () => {
    const { operator } = await grantedOperator();
    await signInOperator(fx, CCI_HOST, operator);
    const changes = await loggedChanges(
      fx.testDb.adminUrl,
      GLOBAL_LOG,
      'platform.account',
      operator.id,
    );
    // Created and made an operator by the test, then enrolled and confirmed by the operator.
    expect(changes.slice(2).map((change) => [change.action, change.actor])).toEqual([
      ['update', `operator:${operator.id}`],
      ['update', `operator:${operator.id}`],
    ]);
  });

  it('signs an operator out', async () => {
    const { operator } = await grantedOperator();
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    await getMe(fx.api, CCI_HOST, cookie).expect(401);
  });

  it('starts no operator session through single sign-on', async () => {
    const { operator } = await grantedOperator();
    loginAs(idp, operator);
    const response = await signInThroughProvider(fx.api, CCI_HOST);
    expect(response.status).toBe(403);
    expect(bodyOf(response)).toEqual(OIDC_NO_ACCESS);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from platform.session where account_id = $1',
      [operator.id],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('signs in an operator who is a member of the school as that member', async () => {
    const operator = await createOperator(fx);
    await addMembership(fx, operator, fx.oak);
    const signedIn = await postSignIn(fx.api, OAK_HOST, operator.email, operator.password).expect(
      200,
    );
    expect(bodyOf(signedIn)).toEqual({ mfaRequired: false });
    const me = await getMe(fx.api, OAK_HOST, cookieHeaderOf(signedIn)).expect(200);
    expect(bodyOf(me)).not.toHaveProperty('supportGrant');
  });
});
