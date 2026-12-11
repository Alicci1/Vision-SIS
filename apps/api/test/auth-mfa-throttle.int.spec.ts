// Guessing codes. A wrong or reused code counts as a failed sign-in for the account's email, in the same sign-in
// throttle as wrong passwords: five failures within 15 minutes lock the email for 15 minutes. A locked email has every
// code refused with the same 401, without the code being checked, and its password sign-ins refused too. A sign-in
// that still needs its second factor has not succeeded yet, so signing in again with the password does not clear the
// count; an accepted code does. A code sent with no secret to check it against counts nothing. Each code is accepted
// once, also when two sessions send it at the same moment. Many guesses at once: auth-burst.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  getMe,
  signIn,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import {
  accountMfa,
  codeAt,
  enroll,
  enrollAndConfirm,
  MFA_FAILED,
  postVerify,
  postVerifyBody,
  setMfaRequired,
  STEP_MS,
  wrongCodeAt,
} from './helpers/mfa';
import { expectRefused, FAILURES_TO_LOCK, LOCK_MS } from './helpers/sign-in';

/** Codes sent with no secret: more than the lock allows. */
const CODES_WITHOUT_SECRET = 8;
/** Six digits, sent where no code can be right. */
const ANY_CODE = '123456';

/** A member of CCI holding a role that requires multi-factor sign-in, signed in, with an enrolment started. */
interface Enrolling {
  readonly account: TestAccount;
  readonly cookie: string;
  readonly secret: string;
}

describe('guessing one-time codes', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  async function enrolling(): Promise<Enrolling> {
    const account = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, account, fx.cci);
    const cookie = await signIn(fx.api, CCI_HOST, account);
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    return { account, cookie, secret };
  }

  async function expectCodeRefused(cookie: string, code: string): Promise<void> {
    await postVerify(fx.api, CCI_HOST, cookie, code)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_FAILED);
      });
  }

  async function sendWrongCodes(cookie: string, secret: string, times: number): Promise<void> {
    for (let attempt = 0; attempt < times; attempt += 1) {
      await expectCodeRefused(cookie, wrongCodeAt(secret, fx.clock.now()));
    }
  }

  it('locks after five wrong codes, and refuses the sixth without checking it even when it is right', async () => {
    const { account, cookie, secret } = await enrolling();
    await sendWrongCodes(cookie, secret, FAILURES_TO_LOCK);
    const before = await accountMfa(fx, account);
    await expectCodeRefused(cookie, codeAt(secret, fx.clock.now()));
    // Not checked: the code was not used up, and nothing was confirmed.
    expect(await accountMfa(fx, account)).toEqual(before);
    expect(before).toMatchObject({ enrolledAt: null, lastStep: null });
    await getMe(fx.api, CCI_HOST, cookie).expect(403);
    // The same lock refuses the password.
    await expectRefused(fx, CCI_HOST, account.email, account.password);
    fx.clock.advance(LOCK_MS - 1);
    await expectCodeRefused(cookie, codeAt(secret, fx.clock.now()));
    fx.clock.advance(1);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('counts a reused code as a failure', async () => {
    const { account, cookie, secret } = await enrolling();
    const code = codeAt(secret, fx.clock.now());
    await postVerify(fx.api, CCI_HOST, cookie, code).expect(204);
    const second = await signIn(fx.api, CCI_HOST, account);
    for (let attempt = 0; attempt < FAILURES_TO_LOCK; attempt += 1) {
      await expectCodeRefused(second, code);
    }
    fx.clock.advance(STEP_MS);
    await expectCodeRefused(second, codeAt(secret, fx.clock.now()));
  });

  it('counts wrong codes from every session of the account together', async () => {
    const { account, cookie, secret } = await enrolling();
    const second = await signIn(fx.api, CCI_HOST, account);
    await sendWrongCodes(cookie, secret, FAILURES_TO_LOCK - 2);
    await sendWrongCodes(second, secret, 2);
    await expectCodeRefused(cookie, codeAt(secret, fx.clock.now()));
  });

  it('counts wrong codes and wrong passwords together', async () => {
    const { account, cookie, secret } = await enrolling();
    await sendWrongCodes(cookie, secret, FAILURES_TO_LOCK - 1);
    await expectRefused(fx, CCI_HOST, account.email, WRONG_PASSWORD);
    await expectCodeRefused(cookie, codeAt(secret, fx.clock.now()));
  });

  it('does not clear wrong codes when the person signs in again with the password', async () => {
    const { account, cookie, secret } = await enrolling();
    await sendWrongCodes(cookie, secret, FAILURES_TO_LOCK - 1);
    // The password is right, but the new session still needs its second factor: not yet a successful sign-in.
    const again = await signIn(fx.api, CCI_HOST, account);
    await sendWrongCodes(again, secret, 1);
    await expectCodeRefused(again, codeAt(secret, fx.clock.now()));
    await expectRefused(fx, CCI_HOST, account.email, account.password);
  });

  it('does not clear wrong codes on a password sign-in of an enrolled account where nothing requires it', async () => {
    const account = await createMember(fx, [fx.cci]);
    const first = await signIn(fx.api, CCI_HOST, account);
    const { secret } = await enrollAndConfirm(fx, CCI_HOST, first);
    const unverified = await signIn(fx.api, CCI_HOST, account);
    await sendWrongCodes(unverified, secret, FAILURES_TO_LOCK - 1);
    const again = await signIn(fx.api, CCI_HOST, account);
    await sendWrongCodes(again, secret, 1);
    await expectCodeRefused(again, codeAt(secret, fx.clock.now()));
  });

  it('starts counting again once a code is accepted', async () => {
    const { account, cookie, secret } = await enrolling();
    await sendWrongCodes(cookie, secret, FAILURES_TO_LOCK - 1);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
    fx.clock.advance(STEP_MS);
    const second = await signIn(fx.api, CCI_HOST, account);
    await sendWrongCodes(second, secret, FAILURES_TO_LOCK - 1);
    await postVerify(fx.api, CCI_HOST, second, codeAt(secret, fx.clock.now())).expect(204);
  });

  it('counts no failure for a request refused as malformed', async () => {
    const { cookie, secret } = await enrolling();
    for (let attempt = 0; attempt <= FAILURES_TO_LOCK; attempt += 1) {
      await postVerifyBody(fx.api, CCI_HOST, cookie, { code: 'x' }).expect(400);
    }
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
  });

  // No secret to check a code against: nothing can be guessed, so nothing is counted.
  it('counts no failure for codes sent before any enrolment', async () => {
    const account = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, account, fx.cci);
    const cookie = await signIn(fx.api, CCI_HOST, account);
    for (let attempt = 0; attempt < CODES_WITHOUT_SECRET; attempt += 1) {
      await expectCodeRefused(cookie, ANY_CODE);
    }
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('accepts a code once when two sessions send it at the same moment', async () => {
    const { account, cookie, secret } = await enrolling();
    const second = await signIn(fx.api, CCI_HOST, account);
    const code = codeAt(secret, fx.clock.now());
    const responses = await Promise.all(
      [cookie, second].map((session) => postVerify(fx.api, CCI_HOST, session, code)),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([204, 401]);
    const verified = await Promise.all(
      [cookie, second].map(async (session) => (await getMe(fx.api, CCI_HOST, session)).status),
    );
    expect(verified.sort()).toEqual([200, 403]);
  });
});
