// Multi-factor sign-in with time-based one-time codes (RFC 6238: HMAC-SHA-1, 6 digits, 30-second steps, one step of
// drift either side). A signed-in person enrols: the API makes a secret, keeps it only encrypted, and shows it as base32
// and as an otpauth URL. The first code accepted confirms the enrolment, and from then on the API never replaces the
// secret. An accepted code marks only the session that sent it as verified, and is accepted once.
// When MFA is required: auth-mfa-guard.int.spec.ts. Wrong codes and the lock: auth-mfa-throttle.int.spec.ts. The
// database's own guards and the audit log: auth-mfa-db.int.spec.ts. The code algorithm alone: totp.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  cookieHeaderOf,
  createMember,
  getMe,
  postSignIn,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import {
  accountMfa,
  codeAt,
  enroll,
  enrollAndConfirm,
  MFA_ALREADY_ENROLLED,
  MFA_FAILED,
  MFA_REQUIRED,
  postEnroll,
  postVerify,
  postVerifyBody,
  setMfaRequired,
  STEP_MS,
  wrongCodeAt,
} from './helpers/mfa';

const UNAUTHORIZED = { error: 'unauthorized', message: 'Unauthorized' };
// 20 random bytes in base32: 32 characters, no padding.
const SECRET_PATTERN = /^[A-Z2-7]{32}$/;
const validationErrorSchema = z.object({
  error: z.literal('validation_failed'),
  fields: z.record(z.string(), z.string()),
});

/** A member of CCI whose membership there requires multi-factor sign-in, signed in at CCI. */
interface SignedInMember {
  readonly account: TestAccount;
  readonly cookie: string;
}

describe('multi-factor sign-in', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  async function requiredMember(): Promise<SignedInMember> {
    const account = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, account, fx.cci);
    return { account, cookie: await signIn(fx.api, CCI_HOST, account) };
  }

  async function expectMfaRequired(cookie: string): Promise<void> {
    await getMe(fx.api, CCI_HOST, cookie)
      .expect(403)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_REQUIRED);
      });
  }

  async function expectCodeRefused(cookie: string, code: string): Promise<void> {
    await postVerify(fx.api, CCI_HOST, cookie, code)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_FAILED);
      });
  }

  it('enroll then verify unlocks me', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    const response = await postSignIn(fx.api, CCI_HOST, ada.email, ada.password).expect(200);
    expect(bodyOf(response)).toEqual({ mfaRequired: true });
    const cookie = cookieHeaderOf(response);
    await expectMfaRequired(cookie);
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, CCI_HOST, cookie)
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toMatchObject({ account: { id: ada.id, email: ada.email } });
      });
  });

  it('a wrong code returns 401', async () => {
    const { cookie } = await requiredMember();
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    await expectCodeRefused(cookie, wrongCodeAt(secret, fx.clock.now()));
    await expectMfaRequired(cookie);
  });

  it('a reused code returns 401', async () => {
    const { account, cookie } = await requiredMember();
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    const code = codeAt(secret, fx.clock.now());
    await postVerify(fx.api, CCI_HOST, cookie, code).expect(204);
    // Another session of the same person, sending the code just used.
    const second = await signIn(fx.api, CCI_HOST, account);
    await expectCodeRefused(second, code);
    // A step later the code is still inside the drift window, and still used.
    fx.clock.advance(STEP_MS);
    await expectCodeRefused(second, code);
    await expectMfaRequired(second);
    await postVerify(fx.api, CCI_HOST, second, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, CCI_HOST, second).expect(200);
  });

  it('an MFA-required member without verification gets 403 mfa_required on me', async () => {
    const { cookie } = await requiredMember();
    await expectMfaRequired(cookie);
    // A secret that is only pending is not a verification either.
    await enroll(fx.api, CCI_HOST, cookie);
    await expectMfaRequired(cookie);
  });

  it('a member with no MFA requirement is not asked', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const response = await postSignIn(fx.api, CCI_HOST, ada.email, ada.password).expect(200);
    expect(bodyOf(response)).toEqual({ mfaRequired: false });
    await getMe(fx.api, CCI_HOST, cookieHeaderOf(response)).expect(200);
  });

  it('shows the secret in base32 and as an otpauth URL, and stores it only encrypted', async () => {
    const { account, cookie } = await requiredMember();
    const enrolment = await enroll(fx.api, CCI_HOST, cookie);
    expect(enrolment.secret).toMatch(SECRET_PATTERN);
    const label = `VisionSIS:${account.email.replace('@', '%40')}`;
    expect(enrolment.otpauthUrl).toBe(
      `otpauth://totp/${label}?secret=${enrolment.secret}&issuer=VisionSIS&algorithm=SHA1&digits=6&period=30`,
    );
    const { secretEnc } = await accountMfa(fx, account);
    expect(secretEnc).not.toBeNull();
    expect(secretEnc).not.toContain(enrolment.secret);
    // Sealed with the app's global key: the base32 text itself, as the authenticator holds it.
    expect(fx.app.get(Crypto).decryptGlobal(secretEnc ?? '')).toBe(enrolment.secret);
  });

  it('makes a new secret each time enrolment starts again, replacing the pending one', async () => {
    const { cookie } = await requiredMember();
    const first = await enroll(fx.api, CCI_HOST, cookie);
    const second = await enroll(fx.api, CCI_HOST, cookie);
    expect(second.secret).not.toBe(first.secret);
    await expectCodeRefused(cookie, codeAt(first.secret, fx.clock.now()));
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(second.secret, fx.clock.now())).expect(204);
  });

  it('refuses to enrol again once enrolment is confirmed, and keeps the secret', async () => {
    const { account, cookie } = await requiredMember();
    const { secret } = await enrollAndConfirm(fx, CCI_HOST, cookie);
    const confirmed = await accountMfa(fx, account);
    await postEnroll(fx.api, CCI_HOST, cookie)
      .expect(409)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_ALREADY_ENROLLED);
      });
    // Nor can a new session, which holds only the password, replace the second factor.
    const other = await signIn(fx.api, CCI_HOST, account);
    await postEnroll(fx.api, CCI_HOST, other).expect(409);
    expect(await accountMfa(fx, account)).toEqual(confirmed);
    await postVerify(fx.api, CCI_HOST, other, codeAt(secret, fx.clock.now())).expect(204);
  });

  it('confirms the enrolment with the first code accepted, at the app clock', async () => {
    const { account, cookie } = await requiredMember();
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    expect(await accountMfa(fx, account)).toMatchObject({ enrolledAt: null, lastStep: null });
    const at = fx.clock.now();
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, at)).expect(204);
    expect(await accountMfa(fx, account)).toMatchObject({
      enrolledAt: at,
      lastStep: Math.floor(at.getTime() / STEP_MS),
    });
    // A later code keeps the first confirmation and moves the last step on.
    fx.clock.advance(STEP_MS);
    const other = await signIn(fx.api, CCI_HOST, account);
    await postVerify(fx.api, CCI_HOST, other, codeAt(secret, fx.clock.now())).expect(204);
    expect(await accountMfa(fx, account)).toMatchObject({
      enrolledAt: at,
      lastStep: Math.floor(at.getTime() / STEP_MS) + 1,
    });
  });

  it.each([-1, 0, 1])('accepts the code %i steps from now', async (stepsAway) => {
    const { cookie } = await requiredMember();
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now(), stepsAway)).expect(
      204,
    );
  });

  it.each([-2, 2])('refuses the code %i steps from now', async (stepsAway) => {
    const { cookie } = await requiredMember();
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    await expectCodeRefused(cookie, codeAt(secret, fx.clock.now(), stepsAway));
  });

  it('gives one 401 body for a wrong code, a reused code and an account with no secret', async () => {
    const { account, cookie } = await requiredMember();
    const noSecret = await postVerify(fx.api, CCI_HOST, cookie, '123456');
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    const wrong = await postVerify(fx.api, CCI_HOST, cookie, wrongCodeAt(secret, fx.clock.now()));
    const code = codeAt(secret, fx.clock.now());
    await postVerify(fx.api, CCI_HOST, cookie, code).expect(204);
    const reused = await postVerify(
      fx.api,
      CCI_HOST,
      await signIn(fx.api, CCI_HOST, account),
      code,
    );
    for (const refusal of [noSecret, wrong, reused]) {
      expect(refusal.status).toBe(401);
      expect(bodyOf(refusal)).toEqual(MFA_FAILED);
    }
  });

  it.each([
    ['five digits', { code: '12345' }, 'code'],
    ['seven digits', { code: '1234567' }, 'code'],
    ['letters', { code: 'abcdef' }, 'code'],
    ['a number', { code: 123456 }, 'code'],
    ['spaces around the digits', { code: ' 123456 ' }, 'code'],
    ['full-width digits', { code: '１２３４５６' }, 'code'],
    ['no code', {}, 'code'],
    ['an unknown property', { code: '123456', remember: true }, 'remember'],
  ])('refuses %s with 400', async (_case, body, field) => {
    const { cookie } = await requiredMember();
    await enroll(fx.api, CCI_HOST, cookie);
    const r = await postVerifyBody(fx.api, CCI_HOST, cookie, body).expect(400);
    expect(Object.keys(validationErrorSchema.parse(bodyOf(r)).fields)).toEqual([field]);
  });

  it('verifies only the session that sent the code', async () => {
    const { account, cookie } = await requiredMember();
    const other = await signIn(fx.api, CCI_HOST, account);
    await enrollAndConfirm(fx, CCI_HOST, cookie);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await expectMfaRequired(other);
  });

  it('refuses enrolment and verification without a session', async () => {
    for (const response of [
      await postEnroll(fx.api, CCI_HOST),
      await postVerifyBody(fx.api, CCI_HOST, undefined, { code: '123456' }),
    ]) {
      expect(response.status).toBe(401);
      expect(bodyOf(response)).toEqual(UNAUTHORIZED);
    }
  });

  it('marks the enrolment not to be stored, and logs no code, secret or otpauth URL', async () => {
    const { cookie } = await requiredMember();
    const response = await postEnroll(fx.api, CCI_HOST, cookie).expect(200);
    expect(response.get('Cache-Control')).toBe('no-store');
    const { secret, otpauthUrl } = z
      .object({ secret: z.string(), otpauthUrl: z.string() })
      .parse(bodyOf(response));
    const wrong = wrongCodeAt(secret, fx.clock.now());
    await expectCodeRefused(cookie, wrong);
    const right = codeAt(secret, fx.clock.now());
    await postVerify(fx.api, CCI_HOST, cookie, right).expect(204);
    const logged = fx.app.logger.allText();
    for (const value of [secret, otpauthUrl, wrong, right]) {
      expect(logged).not.toContain(value);
    }
  });
});
