// Local sign-in at a school's address. Accounts are global; memberships belong to one school. Every refusal gives
// the same 401 body after the same work, and five failures in 15 minutes lock the submitted email for 15 minutes
// (more on that in auth-throttle.int.spec.ts).
// Review focus 5: a session cookie issued at one school's address is refused at another's, even for a member of both.
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyOf } from './helpers/app';
import {
  addMembership,
  CCI_HOST,
  cookieHeaderOf,
  createAccount,
  createMember,
  emailWithoutAccount,
  getMe,
  OAK_HOST,
  postSignIn,
  postSignOut,
  sessionCookieOf,
  sessionTokenOf,
  setCookiesOf,
  SIGN_IN_PATH,
  signIn,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
} from './helpers/auth';
import {
  checksDuring,
  expectRefused,
  expectSignedIn,
  failTimes,
  FAILURES_TO_LOCK,
  LOCK_MS,
  SIGN_IN_FAILED,
} from './helpers/sign-in';

const UNAUTHORIZED = { error: 'unauthorized', message: 'Unauthorized' };
const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 1024;
const EMAIL_DOMAIN = '@example.test';

const validationErrorSchema = z.object({
  error: z.literal('validation_failed'),
  fields: z.record(z.string(), z.string()),
});
const headersSchema = z.record(z.string(), z.union([z.string(), z.array(z.string())]));

/** A response's headers apart from Date, which only tells the time. */
function headersBesidesDate(response: Response): Record<string, string | string[]> {
  const headers: unknown = response.headers;
  return Object.fromEntries(
    Object.entries(headersSchema.parse(headers)).filter(([name]) => name !== 'date'),
  );
}

/** One sign-in attempt that must be refused, and why. */
interface Attempt {
  readonly label: string;
  readonly email: string;
  readonly password: string;
}

describe('local sign-in', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Every kind of sign-in at CCI that must be refused, each with a new account. */
  async function refusedAttempts(): Promise<Attempt[]> {
    const member = await createMember(fx, [fx.cci]);
    const oakOnly = await createMember(fx, [fx.oak]);
    const suspended = await createAccount(fx);
    await addMembership(fx, suspended, fx.cci, 'suspended');
    const disabled = await createMember(fx, [fx.cci], { status: 'disabled' });
    const passwordless = await createMember(fx, [fx.cci], { password: null });
    const locked = await createMember(fx, [fx.cci]);
    await failTimes(fx, locked, FAILURES_TO_LOCK);
    return [
      { label: 'unknown email', email: emailWithoutAccount(), password: member.password },
      { label: 'wrong password', email: member.email, password: WRONG_PASSWORD },
      { label: 'member of another school only', email: oakOnly.email, password: oakOnly.password },
      { label: 'suspended membership', email: suspended.email, password: suspended.password },
      { label: 'disabled account', email: disabled.email, password: disabled.password },
      { label: 'account without a password', email: passwordless.email, password: WRONG_PASSWORD },
      { label: 'locked account', email: locked.email, password: locked.password },
    ];
  }

  it('signs in a member and returns me', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const response = await postSignIn(fx.api, CCI_HOST, ada.email, ada.password).expect(200);
    expect(bodyOf(response)).toEqual({ mfaRequired: false });
    await getMe(fx.api, CCI_HOST, cookieHeaderOf(response))
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({
          account: { id: ada.id, email: ada.email },
          institution: { id: fx.cci.id, slug: 'cci', name: 'CCI' },
          permissions: [],
        });
      });
  });

  it('gives one 401 body for unknown email, wrong password and non-member', async () => {
    const bodies: string[] = [];
    const headers: { label: string; headers: Record<string, string | string[]> }[] = [];
    for (const attempt of await refusedAttempts()) {
      const r = await postSignIn(fx.api, CCI_HOST, attempt.email, attempt.password);
      expect(r.status, attempt.label).toBe(401);
      expect(setCookiesOf(r), attempt.label).toEqual([]);
      bodies.push(JSON.stringify(bodyOf(r)));
      headers.push({ label: attempt.label, headers: headersBesidesDate(r) });
    }
    expect(new Set(bodies)).toHaveProperty('size', 1);
    expect(bodies[0]).toBe(JSON.stringify(SIGN_IN_FAILED));
    // Nor do the headers tell the cases apart.
    const [first] = headers;
    for (const refusal of headers) {
      expect(refusal.headers, refusal.label).toEqual(first?.headers);
    }
  });

  it('checks a password exactly once on every attempt, so the time taken tells no case apart', async () => {
    const member = await createMember(fx, [fx.cci]);
    const attempts = [
      ...(await refusedAttempts()),
      { label: 'success', email: member.email, password: member.password },
    ];
    for (const attempt of attempts) {
      const checks = await checksDuring(fx, () =>
        postSignIn(fx.api, CCI_HOST, attempt.email, attempt.password),
      );
      expect(checks, attempt.label).toBe(1);
    }
  });

  it('rejects a session cookie at another school even for a member of both', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const cookie = await signIn(fx.api, CCI_HOST, dual);
    await getMe(fx.api, OAK_HOST, cookie)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNAUTHORIZED);
      });
    // The cookie still works where it was issued, and signing in at Oak gives Oak its own session.
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    const oakCookie = await signIn(fx.api, OAK_HOST, dual);
    await getMe(fx.api, OAK_HOST, oakCookie)
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toMatchObject({ institution: { id: fx.oak.id, slug: 'oak' } });
      });
    await getMe(fx.api, CCI_HOST, oakCookie).expect(401);
  });

  it('sign-out revokes the session', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await postSignOut(fx.api, CCI_HOST, cookie)
      .expect(204)
      .expect((r) => {
        expect(sessionCookieOf(r)).toEqual({
          name: '__Host-vsid',
          value: '',
          maxAge: 0,
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
        });
      });
    await getMe(fx.api, CCI_HOST, cookie)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNAUTHORIZED);
      });
    // A revoked session cannot sign out again either.
    await postSignOut(fx.api, CCI_HOST, cookie).expect(401);
  });

  it('refuses sign-out without a session', async () => {
    await postSignOut(fx.api, CCI_HOST)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNAUTHORIZED);
      });
  });

  it('finds the account whatever the case of the email and the spaces around it', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await postSignIn(fx.api, CCI_HOST, ada.email.toUpperCase(), ada.password).expect(200);
    await postSignIn(fx.api, CCI_HOST, ` ${ada.email}\t`, ada.password).expect(200);
  });

  it('uses the password exactly as typed, spaces included', async () => {
    const spaced = await createMember(fx, [fx.cci], { password: '  two  spaces  ' });
    await expectRefused(fx, CCI_HOST, spaced.email, spaced.password.trim());
    await expectSignedIn(fx, CCI_HOST, spaced);
  });

  it('takes control characters in a password to the password check alone, never the database', async () => {
    const controlled = await createMember(fx, [fx.cci], {
      password: 'nul \u0000 del \u007f c1 \u0085 tab \t',
    });
    const logged = fx.app.logger.entries.length;
    const checks = await checksDuring(fx, async () => {
      await expectRefused(fx, CCI_HOST, controlled.email, `\u0000${controlled.password}`);
      await expectSignedIn(fx, CCI_HOST, controlled);
    });
    expect(checks).toBe(2);
    // A NUL sent to the database would have failed the request with a logged error.
    expect(fx.app.logger.entries.slice(logged)).toEqual([]);
  });

  it.each([
    [
      'an email over 254 characters',
      {
        email: `${'a'.repeat(MAX_EMAIL_LENGTH + 1 - EMAIL_DOMAIN.length)}${EMAIL_DOMAIN}`,
        password: 'x',
      },
      'email',
    ],
    [
      'a password over 1024 characters',
      { email: `a${EMAIL_DOMAIN}`, password: 'x'.repeat(MAX_PASSWORD_LENGTH + 1) },
      'password',
    ],
    ['an empty password', { email: `a${EMAIL_DOMAIN}`, password: '' }, 'password'],
    ['an email that is not text', { email: 42, password: 'x' }, 'email'],
    // The database cannot hold a NUL in text, and no email has a control character.
    ['an email with a NUL', { email: `a\u0000b${EMAIL_DOMAIN}`, password: 'x' }, 'email'],
    ['an email ending in a NUL', { email: `a${EMAIL_DOMAIN}\u0000`, password: 'x' }, 'email'],
    ['an email with a line break inside', { email: `a\nb${EMAIL_DOMAIN}`, password: 'x' }, 'email'],
    ['an email with a DEL', { email: `a\u007fb${EMAIL_DOMAIN}`, password: 'x' }, 'email'],
    ['an email with a C1 control', { email: `a\u0085b${EMAIL_DOMAIN}`, password: 'x' }, 'email'],
    [
      'an unknown property',
      { email: `a${EMAIL_DOMAIN}`, password: 'x', remember: true },
      'remember',
    ],
  ])('refuses %s with 400 before any password check', async (_case, body, field) => {
    const checks = await checksDuring(fx, async () => {
      const r = await fx.api.post(SIGN_IN_PATH).set('Host', CCI_HOST).send(body).expect(400);
      expect(Object.keys(validationErrorSchema.parse(bodyOf(r)).fields)).toEqual([field]);
    });
    expect(checks).toBe(0);
  });

  it('accepts the longest email and password allowed', async () => {
    const longest = await createMember(fx, [fx.cci], {
      email: `${'l'.repeat(MAX_EMAIL_LENGTH - EMAIL_DOMAIN.length)}${EMAIL_DOMAIN}`,
      password: 'p'.repeat(MAX_PASSWORD_LENGTH),
    });
    await expectSignedIn(fx, CCI_HOST, longest);
  });

  it('locks after five failures', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK);
    // Locked: even the right password gets the same refusal.
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
    fx.clock.advance(LOCK_MS - 1);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
    fx.clock.advance(1);
    await expectSignedIn(fx, CCI_HOST, ada);
  });

  it('logs no email, password or session token', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await expectRefused(fx, CCI_HOST, ada.email, WRONG_PASSWORD);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    const logged = fx.app.logger.allText();
    for (const secret of [ada.email, ada.password, WRONG_PASSWORD, sessionTokenOf(cookie)]) {
      expect(logged).not.toContain(secret);
    }
  });
});
