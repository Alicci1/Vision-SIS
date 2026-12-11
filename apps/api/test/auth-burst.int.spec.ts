// Guesses sent at the same moment. The sign-in throttle takes the attempts with one email one at a time: each reads
// the lock, is checked and is counted before the next one starts. However many guesses arrive together, no more are
// checked than the lock allows, five, and every later one is refused unchecked. For one-time codes and for passwords
// alike; a refused password is still checked once, against the dummy hash, so every refusal costs the same.
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CCI_HOST,
  createMember,
  getMe,
  postSignIn,
  signIn,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
} from './helpers/auth';
import { codeAt, enrollAndConfirm, postVerify } from './helpers/mfa';
import { expectSignedIn, FAILURES_TO_LOCK, LOCK_MS } from './helpers/sign-in';

/** Guesses in the first burst: ten times what the lock allows. */
const BURST = 10 * FAILURES_TO_LOCK;
/** Wrong guesses sent together with the right one once the email is locked. */
const LOCKED_BURST = 2 * FAILURES_TO_LOCK;
const CODE_DIGITS = 6;
// The steps whose codes the app accepts: this one and one either side.
const ACCEPTED_OFFSETS = [-1, 0, 1];

/** Different codes the app must refuse at the moment: none is the secret's code there or one step either side. */
function wrongCodesAt(secret: string, at: Date, count: number): string[] {
  const accepted = new Set(ACCEPTED_OFFSETS.map((offset) => codeAt(secret, at, offset)));
  const codes: string[] = [];
  for (let n = 0; codes.length < count; n += 1) {
    const code = String(n).padStart(CODE_DIGITS, '0');
    if (!accepted.has(code)) {
      codes.push(code);
    }
  }
  return codes;
}

/** Sends every request at once and gives their statuses, in the order given. */
async function statusesOf(requests: readonly PromiseLike<Response>[]): Promise<number[]> {
  const responses = await Promise.all(requests);
  return responses.map((response) => response.status);
}

describe('guesses sent at the same moment', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  it('checks five of many codes sent at once, then refuses the right code unchecked', async () => {
    const account = await createMember(fx, [fx.cci]);
    const { secret } = await enrollAndConfirm(
      fx,
      CCI_HOST,
      await signIn(fx.api, CCI_HOST, account),
    );
    const cookie = await signIn(fx.api, CCI_HOST, account);
    const before = fx.totp.codeChecks;
    const guesses = wrongCodesAt(secret, fx.clock.now(), BURST);
    const statuses = await statusesOf(
      guesses.map((code) => postVerify(fx.api, CCI_HOST, cookie, code)),
    );
    expect(statuses).toEqual(guesses.map(() => 401));
    expect(fx.totp.codeChecks - before).toBe(FAILURES_TO_LOCK);
    // Locked: the right code, sent at once with more wrong ones, is refused with them, and no code is checked.
    const withRight = [
      ...wrongCodesAt(secret, fx.clock.now(), LOCKED_BURST),
      codeAt(secret, fx.clock.now()),
    ];
    const lockedStatuses = await statusesOf(
      withRight.map((code) => postVerify(fx.api, CCI_HOST, cookie, code)),
    );
    expect(lockedStatuses).toEqual(withRight.map(() => 401));
    expect(fx.totp.codeChecks - before).toBe(FAILURES_TO_LOCK);
    await getMe(fx.api, CCI_HOST, cookie).expect(403);
    // Refused only for the lock: once it ends, the code of the moment is accepted.
    fx.clock.advance(LOCK_MS);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('checks five of many passwords sent at once against the account, then refuses the right one', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const checksBefore = fx.hasher.verifications;
    const againstAccountBefore = fx.hasher.storedHashChecks;
    const guesses = Array.from({ length: BURST }, (_, i) => `${WRONG_PASSWORD} ${String(i)}`);
    const statuses = await statusesOf(
      guesses.map((password) => postSignIn(fx.api, CCI_HOST, ada.email, password)),
    );
    expect(statuses).toEqual(guesses.map(() => 401));
    // Still exactly one check per attempt: five against the account's hash, the rest against the dummy hash.
    expect(fx.hasher.verifications - checksBefore).toBe(BURST);
    expect(fx.hasher.storedHashChecks - againstAccountBefore).toBe(FAILURES_TO_LOCK);
    const withRight = [...guesses.slice(0, LOCKED_BURST), ada.password];
    const lockedStatuses = await statusesOf(
      withRight.map((password) => postSignIn(fx.api, CCI_HOST, ada.email, password)),
    );
    expect(lockedStatuses).toEqual(withRight.map(() => 401));
    expect(fx.hasher.verifications - checksBefore).toBe(BURST + withRight.length);
    expect(fx.hasher.storedHashChecks - againstAccountBefore).toBe(FAILURES_TO_LOCK);
    fx.clock.advance(LOCK_MS);
    await expectSignedIn(fx, CCI_HOST, ada);
  });
});
