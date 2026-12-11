// The operator tier (Task 10). Operator staff create a school from the command line, and enter a school's data only
// under a time-limited support grant its administrator gives: then every change is recorded under operator:<id>.
// These are the brief's five tests. The rest: operator-cli, operator-grants, operator-session and password-setup.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorSummary, ROLES_PATH, signedInWith } from './helpers/access';
import { bodyOf } from './helpers/app';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import {
  CCI_HOST,
  cookieHeaderOf,
  createMember,
  getMe,
  postSignIn,
  setCookiesOf,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { codeAt, enroll, postVerify } from './helpers/mfa';
import {
  ALL_KEYS,
  createOperator,
  giveGrant,
  grantApi,
  headersBesidesDate,
  HOUR_MS,
  postPasswordSetup,
  signInOperator,
} from './helpers/operator';
import { createSchool, setupTokenOf } from './helpers/operator-cli';
import { SIGN_IN_FAILED } from './helpers/sign-in';

const PINE_HOST = 'pine.test.local';
const ADMIN_PASSWORD = 'an invented admin passphrase';
const meSchema = z.object({
  institution: z.object({ slug: z.string() }),
  permissions: z.array(z.string()),
});

describe('operator tier', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** A signed-in member of CCI who may manage the institution, and so give support grants. */
  async function cciAdmin(): Promise<ReturnType<typeof grantApi>> {
    const admin = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.institution.manage'],
    });
    return grantApi(fx.api, CCI_HOST, admin.cookie);
  }

  it('creates with the command a school whose administrator can sign in', async () => {
    const run = await createSchool(fx, { slug: 'pine', adminEmail: 'Head@Pine.example.test' });
    expect(run.exitCode).toBe(0);
    await postPasswordSetup(fx.api, PINE_HOST, {
      token: setupTokenOf(run, PINE_HOST),
      password: ADMIN_PASSWORD,
    }).expect(204);
    // The email was stored as sign-in normalises it, and the administrator role asks for a second factor.
    const signedIn = await postSignIn(
      fx.api,
      PINE_HOST,
      'head@pine.example.test',
      ADMIN_PASSWORD,
    ).expect(200);
    expect(bodyOf(signedIn)).toEqual({ mfaRequired: true });
    const cookie = cookieHeaderOf(signedIn);
    const enrolment = await enroll(fx.api, PINE_HOST, cookie);
    await postVerify(fx.api, PINE_HOST, cookie, codeAt(enrolment.secret, fx.clock.now())).expect(
      204,
    );
    const me = meSchema.parse(bodyOf(await getMe(fx.api, PINE_HOST, cookie).expect(200)));
    expect(me).toEqual({ institution: { slug: 'pine' }, permissions: ALL_KEYS });
  });

  it('refuses an operator without a grant with the same 401 as a non-member', async () => {
    const operator = await createOperator(fx);
    const outsider = await createMember(fx, [fx.oak]);
    const answers: Record<string, string | string[]>[] = [];
    for (const account of [operator, outsider]) {
      const response = await postSignIn(fx.api, CCI_HOST, account.email, account.password);
      expect(response.status).toBe(401);
      expect(bodyOf(response)).toEqual(SIGN_IN_FAILED);
      expect(setCookiesOf(response)).toEqual([]);
      answers.push(headersBesidesDate(response));
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it('signs in an operator under a grant and records its changes as operator:<id>', async () => {
    const operator = await createOperator(fx);
    await giveGrant(await cciAdmin(), operator, 2);
    // Signing in under the grant, the operator enrols and confirms its second factor: its first changes.
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    const changes = await loggedChanges(
      fx.testDb.adminUrl,
      GLOBAL_LOG,
      'platform.account',
      operator.id,
    );
    // Created and made an operator by the test, then changed twice by the operator under its grant.
    expect(changes.slice(2).map((change) => [change.action, change.actor])).toEqual([
      ['update', `operator:${operator.id}`],
      ['update', `operator:${operator.id}`],
    ]);
    // Under the grant it holds no key over roles, so it cannot change who may enter the school.
    await fx.api
      .post(ROLES_PATH)
      .set('Host', CCI_HOST)
      .set('Cookie', cookie)
      .send({ name: 'Made under a grant', requiresMfa: false, permissions: [] })
      .expect(403);
  });

  it('refuses an operator whose grant was revoked or has expired', async () => {
    const grants = await cciAdmin();
    const revokedOperator = await createOperator(fx);
    const revoked = await giveGrant(grants, revokedOperator, 2);
    await grants.revoke(revoked.id).expect(204);
    const expiredOperator = await createOperator(fx);
    await giveGrant(grants, expiredOperator, 1);
    fx.clock.advance(HOUR_MS);
    for (const operator of [revokedOperator, expiredOperator]) {
      await postSignIn(fx.api, CCI_HOST, operator.email, operator.password)
        .expect(401)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(SIGN_IN_FAILED);
        });
    }
  });

  it('refuses a grant of 73 hours', async () => {
    const operator = await createOperator(fx);
    const response = await (
      await cciAdmin()
    )
      .create({ operatorEmail: operator.email, hours: 73 })
      .expect(400);
    expect(errorSummary(response)).toEqual({ error: 'validation_failed', fields: ['hours'] });
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from platform.support_grant where operator_account_id = $1',
      [operator.id],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});
