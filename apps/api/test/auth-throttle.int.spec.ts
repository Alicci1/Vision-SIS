// The sign-in throttle. Five failures with one email within any 15 minutes lock that email for 15 minutes,
// whether or not an account has it, so a response never tells a real email from an invented one. Only failures
// count, a right password at a school where the account is not a member neither counts nor resets, and every
// change is one statement, so attempts made at the same moment are all counted. The table keeps only a SHA-256 of
// each normalised email, never the email.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normaliseEmail } from '../src/platform/auth/email-key';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  emailWithoutAccount,
  OAK_HOST,
  postSignIn,
  sha256,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import {
  checksDuring,
  expectRefused,
  expectSignedIn,
  failTimes,
  FAILURES_TO_LOCK,
  LOCK_MS,
  SIGN_IN_FAILED,
} from './helpers/sign-in';

const REFUSAL = `401 ${JSON.stringify(SIGN_IN_FAILED)}`;
const SECOND_MS = 1000;

describe('sign-in throttle', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** The throttle row of an email, found by the hash of its normalised form: failures it holds and its lock. */
  async function throttleRowOf(email: string): Promise<Record<string, unknown>[]> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select cardinality(recent_failures) as "failureCount", locked_until as "lockedUntil"
       from platform.sign_in_throttle where email_hash = $1`,
      [sha256(normaliseEmail(email))],
    );
    return rows;
  }

  it('throttles an email with no account exactly like a real one', async () => {
    const real = await createMember(fx, [fx.cci]);
    const unknown = emailWithoutAccount();
    /** Five wrong passwords, then the sixth password given: each response and its password check count. */
    async function sixAttempts(
      email: string,
      sixthPassword: string,
    ): Promise<{ responses: string[]; checks: number[] }> {
      const responses: string[] = [];
      const checks: number[] = [];
      for (let attempt = 0; attempt <= FAILURES_TO_LOCK; attempt += 1) {
        const password = attempt < FAILURES_TO_LOCK ? WRONG_PASSWORD : sixthPassword;
        checks.push(
          await checksDuring(fx, async () => {
            const r = await postSignIn(fx.api, CCI_HOST, email, password);
            responses.push(`${String(r.status)} ${JSON.stringify(bodyOf(r))}`);
          }),
        );
      }
      return { responses, checks };
    }
    // The real email's sixth attempt has the right password, refused because the email is locked.
    const forReal = await sixAttempts(real.email, real.password);
    const forUnknown = await sixAttempts(unknown, real.password);
    const expected = {
      responses: forReal.responses.map(() => REFUSAL),
      checks: forReal.checks.map(() => 1),
    };
    expect(forReal).toEqual(expected);
    expect(forUnknown).toEqual(expected);
    // Both emails are locked, in the same way.
    const locked = {
      failureCount: FAILURES_TO_LOCK,
      lockedUntil: new Date(fx.clock.now().getTime() + LOCK_MS),
    };
    expect(await throttleRowOf(real.email)).toEqual([locked]);
    expect(await throttleRowOf(unknown)).toEqual([locked]);
    fx.clock.advance(LOCK_MS);
    await expectSignedIn(fx, CCI_HOST, real);
  });

  it('counts failures for every way of writing the same email', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const upper = ada.email.toUpperCase();
    for (const spelling of [upper, `  ${ada.email}`, `${upper}\t`, ada.email, ` ${upper} `]) {
      await expectRefused(fx, CCI_HOST, spelling, WRONG_PASSWORD);
    }
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  it('locks on a fifth failure just inside 15 minutes of the first', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    fx.clock.advance(LOCK_MS - 1);
    await failTimes(fx, ada, 1);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  it('forgets failures once 15 minutes have passed since the first', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    fx.clock.advance(LOCK_MS);
    await failTimes(fx, ada, 1);
    await expectSignedIn(fx, CCI_HOST, ada);
  });

  // The window trails each attempt: it does not start at some earlier failure and then begin again.
  it('locks on five failures within any 15 minutes', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, 1);
    fx.clock.advance(LOCK_MS - SECOND_MS);
    await failTimes(fx, ada, 3);
    fx.clock.advance(2 * SECOND_MS);
    // The first failure is now over 15 minutes old; the three after it are not, so two more lock.
    await failTimes(fx, ada, 4);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  it('drops each failure from the count once it is 15 minutes old', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, 1);
    fx.clock.advance(LOCK_MS - SECOND_MS);
    await failTimes(fx, ada, 3);
    fx.clock.advance(2 * SECOND_MS);
    // Four failures within the last 15 minutes: one short of a lock.
    await failTimes(fx, ada, 1);
    await expectSignedIn(fx, CCI_HOST, ada);
  });

  it('counts every one of many failures made at the same moment', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const responses = await Promise.all(
      Array.from({ length: 2 * FAILURES_TO_LOCK }, () =>
        postSignIn(fx.api, CCI_HOST, ada.email, WRONG_PASSWORD),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual(responses.map(() => 401));
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  it('starts counting again after a successful sign-in', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    await expectSignedIn(fx, CCI_HOST, ada);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    await expectSignedIn(fx, CCI_HOST, ada);
  });

  it("counts wrong passwords at any school's address, since the account is shared", async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK, OAK_HOST);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  it('does not count a right password at a school where the account is not a member', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    for (let attempt = 0; attempt < FAILURES_TO_LOCK; attempt += 1) {
      await expectRefused(fx, OAK_HOST, ada.email, ada.password);
    }
    await expectSignedIn(fx, CCI_HOST, ada);
  });

  it('does not reset the count on a right password at a school where the account is not a member', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await failTimes(fx, ada, FAILURES_TO_LOCK - 1);
    await expectRefused(fx, OAK_HOST, ada.email, ada.password);
    await failTimes(fx, ada, 1);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
  });

  // Last, so that it also looks at every row the tests above left.
  it('keeps no email address in the throttle table', async () => {
    const ada = await createMember(fx, [fx.cci]);
    for (const email of [ada.email.toUpperCase(), ` ${emailWithoutAccount()} `]) {
      await expectRefused(fx, CCI_HOST, email, WRONG_PASSWORD);
    }
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select to_jsonb(t)::text as "row", encode(email_hash, 'escape') as "keyBytes"
       from platform.sign_in_throttle t`,
    );
    expect(rows.length).toBeGreaterThan(1);
    for (const { row, keyBytes } of rows) {
      // Every email has an @. A hash written as hex, a count or a time never has one.
      expect(row).toMatch(/^\{/);
      expect(row).not.toMatch(/@/);
      // Nor does the key hold an email's own bytes. Every email in this file ends in @example.test.
      expect(keyBytes).not.toMatch(/@example\.test/i);
    }
  });
});
