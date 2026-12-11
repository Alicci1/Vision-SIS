// The session a school's provider starts. It counts as multi-factor verified at that school, it holds the account's
// real session counter, and it records that it was signed in through the provider. Accounts are global, and one
// school's provider vouches for its own school only, so such a session never changes the account's second factor:
// enrolment and verification answer 403 password_session_required before any code is read, checked or counted.
// The provider is the local mock (not verified against the live vendors).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor } from '../src/platform/actor';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  cookieHeaderOf,
  createMember,
  getMe,
  OAK_HOST,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { query } from './helpers/db';
import {
  accountMfa,
  codeAt,
  enroll,
  enrollAndConfirm,
  postEnroll,
  postVerify,
  postVerifyBody,
  setMfaRequired,
  wrongCodeAt,
} from './helpers/mfa';
import { MockOidcProvider } from './helpers/mock-oidc-provider';
import {
  addProvider,
  CCI_CLIENT,
  INSECURE_ISSUER_ENV,
  loginAs,
  signInThroughProvider,
} from './helpers/oidc';
import { expectSignedIn, FAILURES_TO_LOCK } from './helpers/sign-in';

const PASSWORD_SESSION_REQUIRED = {
  error: 'password_session_required',
  message: "This needs a session signed in with the account's password.",
};
const sessionRowSchema = z.object({
  auth_method: z.string(),
  mfa_verified_at: z.date().nullable(),
  created_at: z.date(),
});

describe('a session signed in through the provider', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: INSECURE_ISSUER_ENV });
    idp = await MockOidcProvider.start([CCI_CLIENT], fx.clock);
    // CCI uses single sign-on; Oak signs in with passwords only.
    await addProvider(fx, fx.cci, { issuer: idp.issuer, client: CCI_CLIENT });
  });

  afterAll(async () => {
    try {
      await fx.close();
    } finally {
      await idp.close();
    }
  });

  /** Signs the account in through CCI's provider and returns the Cookie header of its session. */
  async function providerSession(account: TestAccount): Promise<string> {
    loginAs(idp, account);
    const callback = await signInThroughProvider(fx.api, CCI_HOST);
    expect(callback.status).toBe(302);
    return cookieHeaderOf(callback);
  }

  /** The account's sessions, read as the superuser. */
  async function sessionsOf(account: TestAccount): Promise<z.infer<typeof sessionRowSchema>[]> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select auth_method, mfa_verified_at, created_at from platform.session where account_id = $1',
      [account.id],
    );
    return z.array(sessionRowSchema).parse(rows);
  }

  it('records how each session was signed in', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await signIn(fx.api, CCI_HOST, ada);
    await providerSession(ada);
    const methods = (await sessionsOf(ada)).map((session) => session.auth_method);
    expect(methods.sort()).toEqual(['oidc', 'password']);
  });

  it('counts as MFA-verified', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    await getMe(fx.api, CCI_HOST, await providerSession(ada)).expect(200);
    expect(await sessionsOf(ada)).toEqual([
      { auth_method: 'oidc', mfa_verified_at: fx.clock.now(), created_at: fx.clock.now() },
    ]);
  });

  it("holds the account's real session counter: it outlives an earlier end of sessions, not a later one", async () => {
    const ada = await createMember(fx, [fx.cci]);
    await fx.accounts.endAllSessions(accountActor(ada.id), ada.id);
    const cookie = await providerSession(ada);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await fx.accounts.endAllSessions(accountActor(ada.id), ada.id);
    await getMe(fx.api, CCI_HOST, cookie).expect(401);
  });

  it('may not enrol a second factor', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const response = await postEnroll(fx.api, CCI_HOST, await providerSession(ada)).expect(403);
    expect(bodyOf(response)).toEqual(PASSWORD_SESSION_REQUIRED);
    expect(await accountMfa(fx, ada)).toEqual({
      secretEnc: null,
      enrolledAt: null,
      lastStep: null,
    });
  });

  it('may not verify a code: not the right one for a pending enrolment, nor a malformed one', async () => {
    const ada = await createMember(fx, [fx.cci, fx.oak]);
    // Enrolment started with the password at Oak, not yet confirmed.
    const atOak = await signIn(fx.api, OAK_HOST, ada);
    const enrolment = await enroll(fx.api, OAK_HOST, atOak);
    const pending = await accountMfa(fx, ada);
    const cookie = await providerSession(ada);
    const code = codeAt(enrolment.secret, fx.clock.now());
    const right = await postVerify(fx.api, CCI_HOST, cookie, code).expect(403);
    expect(bodyOf(right)).toEqual(PASSWORD_SESSION_REQUIRED);
    const malformed = await postVerifyBody(fx.api, CCI_HOST, cookie, { code: 'x' }).expect(403);
    expect(bodyOf(malformed)).toEqual(PASSWORD_SESSION_REQUIRED);
    expect(await accountMfa(fx, ada)).toEqual(pending);
    // The password session at Oak still confirms it with the same code.
    await postVerify(fx.api, OAK_HOST, atOak, code).expect(204);
  });

  it('cannot lock the password sign-in at another school with wrong codes', async () => {
    const ada = await createMember(fx, [fx.cci, fx.oak]);
    const enrolment = await enrollAndConfirm(fx, OAK_HOST, await signIn(fx.api, OAK_HOST, ada));
    const cookie = await providerSession(ada);
    const wrong = wrongCodeAt(enrolment.secret, fx.clock.now());
    for (let attempt = 0; attempt <= FAILURES_TO_LOCK; attempt += 1) {
      const response = await postVerify(fx.api, CCI_HOST, cookie, wrong).expect(403);
      expect(bodyOf(response)).toEqual(PASSWORD_SESSION_REQUIRED);
    }
    await expectSignedIn(fx, OAK_HOST, ada);
  });

  it('leaves a password session at the same school as it was: it enrols and verifies', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    const enrolment = await enroll(fx.api, CCI_HOST, cookie);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(enrolment.secret, fx.clock.now())).expect(
      204,
    );
    expect((await accountMfa(fx, ada)).enrolledAt).not.toBeNull();
  });
});
