import { expect } from 'vitest';
import { bodyOf } from './app';
import {
  CCI_HOST,
  postSignIn,
  setCookiesOf,
  WRONG_PASSWORD,
  type AuthFixture,
  type TestAccount,
} from './auth';

/** The one body of every refused sign-in. */
export const SIGN_IN_FAILED = { error: 'sign_in_failed', message: 'Sign-in failed.' };
/** Failures within the window that lock an email. */
export const FAILURES_TO_LOCK = 5;
/** How long the failure window and the lock last. */
export const LOCK_MS = 15 * 60_000;

/** Signs in and expects the one refusal: 401, the one body, and no cookie. */
export async function expectRefused(
  fx: AuthFixture,
  host: string,
  email: string,
  password: string,
): Promise<void> {
  await postSignIn(fx.api, host, email, password)
    .expect(401)
    .expect((r) => {
      expect(bodyOf(r)).toEqual(SIGN_IN_FAILED);
      expect(setCookiesOf(r)).toEqual([]);
    });
}

/** Signs in with the account's own password and expects success. */
export async function expectSignedIn(
  fx: AuthFixture,
  host: string,
  account: TestAccount,
): Promise<void> {
  await postSignIn(fx.api, host, account.email, account.password).expect(200);
}

/** Signs in with a wrong password the given number of times, expecting a refusal each time. */
export async function failTimes(
  fx: AuthFixture,
  account: TestAccount,
  times: number,
  host = CCI_HOST,
): Promise<void> {
  for (let attempt = 0; attempt < times; attempt += 1) {
    await expectRefused(fx, host, account.email, WRONG_PASSWORD);
  }
}

/** How many password checks the action caused. */
export async function checksDuring(
  fx: AuthFixture,
  action: () => PromiseLike<unknown>,
): Promise<number> {
  const before = fx.hasher.verifications;
  await action();
  return fx.hasher.verifications - before;
}
