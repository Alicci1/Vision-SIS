// Verifying a code takes two steps, in this order, because the account is a global table, written through SystemDb,
// and the session belongs to one school, written through TenantDb. First the account's last accepted step moves
// forward, under the account's actor, which spends the code. Then the session is marked as verified. It fails closed:
// if the second step fails, or finds the session ended, the code is spent and the session stays unverified, so the
// person uses the next code. The first step spends a code only while the secret is the one it was checked against.
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  getMe,
  sessionTokenOf,
  sha256,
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
  MFA_FAILED,
  postVerify,
  setMfaRequired,
  STEP_MS,
} from './helpers/mfa';
import { TEST_ACTOR } from './helpers/tenancy';

const INTERNAL_ERROR = { error: 'internal_error', message: 'Internal Server Error' };
/** The RFC 6238 test secret in base32: 20 bytes, and no person's. */
const REPLACEMENT_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const POLL_INTERVAL_MS = 20;
const POLL_ATTEMPTS = 250;
const countSchema = z.object({ n: z.number() });
const verifiedSchema = z.object({ verified: z.boolean() });

/** A member of CCI holding a role that requires multi-factor sign-in, signed in, with an enrolment started. */
interface Enrolling {
  readonly account: TestAccount;
  readonly cookie: string;
  readonly secret: string;
}

describe('the two steps of verifying a code', () => {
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

  /** Whether the session the Cookie header carries has passed multi-factor sign-in, read as the superuser. */
  async function sessionVerified(cookie: string): Promise<boolean> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select mfa_verified_at is not null as verified from platform.session where token_hash = $1',
      [sha256(sessionTokenOf(cookie))],
    );
    return verifiedSchema.parse(rows[0]).verified;
  }

  /** Waits until a statement that sets the column is waiting for a row lock. */
  async function waitForUpdateWaiting(column: string): Promise<void> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      const { rows } = await query(
        fx.testDb.adminUrl,
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query like $1`,
        [`%set "${column}"%`],
      );
      if (countSchema.parse(rows[0]).n === 1) {
        return;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    throw new Error(`Expected an update of ${column} to wait for its row`);
  }

  /** Expects the code spent: refused in a session, then the next step's code accepted there. */
  async function expectCodeSpent(
    enrolment: Enrolling,
    cookie: string,
    code: string,
  ): Promise<void> {
    await postVerify(fx.api, CCI_HOST, cookie, code)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_FAILED);
      });
    fx.clock.advance(STEP_MS);
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(enrolment.secret, fx.clock.now())).expect(
      204,
    );
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  }

  it('spends the code but leaves the session unverified when the session ends between the steps', async () => {
    const enrolment = await enrolling();
    const { account, cookie, secret } = enrolment;
    const at = fx.clock.now();
    const code = codeAt(secret, at);
    const tokenHash = sha256(sessionTokenOf(cookie));
    // Holds the session's row, so that marking it waits; ends the session while it waits, then lets it go on.
    const { verifying } = await fx.superuserDb.run(async (trx) => {
      await sql`select from platform.session where token_hash = ${tokenHash} for update`.execute(
        trx,
      );
      const started: Promise<Response> = postVerify(fx.api, CCI_HOST, cookie, code).then(
        (response) => response,
      );
      await waitForUpdateWaiting('mfa_verified_at');
      await sql`update platform.session set revoked_at = ${at} where token_hash = ${tokenHash}`.execute(
        trx,
      );
      return { verifying: started };
    });
    const response = await verifying;
    expect(response.status).toBe(401);
    expect(bodyOf(response)).toEqual(MFA_FAILED);
    expect(await sessionVerified(cookie)).toBe(false);
    // The first step had already spent the code and confirmed the enrolment.
    expect(await accountMfa(fx, account)).toMatchObject({
      enrolledAt: at,
      lastStep: Math.floor(at.getTime() / STEP_MS),
    });
    await expectCodeSpent(enrolment, await signIn(fx.api, CCI_HOST, account), code);
  });

  it('spends the code but leaves the session unverified when marking the session fails', async () => {
    const enrolment = await enrolling();
    const { account, cookie, secret } = enrolment;
    const code = codeAt(secret, fx.clock.now());
    // Makes the second step fail for this account's sessions alone. The id is a UUID the database made.
    await query(
      fx.testDb.adminUrl,
      `create function public.fail_session_mark() returns trigger language plpgsql
       as $$ begin raise exception 'marking the session failed'; end $$`,
    );
    await query(
      fx.testDb.adminUrl,
      `create trigger fail_session_mark before update of mfa_verified_at on platform.session
       for each row when (OLD.account_id = '${account.id}')
       execute function public.fail_session_mark()`,
    );
    try {
      await postVerify(fx.api, CCI_HOST, cookie, code)
        .expect(500)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(INTERNAL_ERROR);
        });
    } finally {
      await query(fx.testDb.adminUrl, 'drop trigger fail_session_mark on platform.session');
      await query(fx.testDb.adminUrl, 'drop function public.fail_session_mark()');
    }
    expect(await sessionVerified(cookie)).toBe(false);
    await getMe(fx.api, CCI_HOST, cookie).expect(403);
    expect((await accountMfa(fx, account)).lastStep).not.toBeNull();
    await expectCodeSpent(enrolment, cookie, code);
  });

  // The first step takes the code only while the secret is still the one it checked the code against.
  it('refuses a code whose pending secret a new enrolment replaced before the code was taken', async () => {
    const { account, cookie, secret } = await enrolling();
    const code = codeAt(secret, fx.clock.now());
    // A pending secret no code was checked against, as a new enrolment from another session would store.
    const replacement = fx.app.get(Crypto).encryptGlobal(REPLACEMENT_SECRET);
    // Holds the account's row, so that taking the code waits after its check; replaces the secret while it waits.
    const { verifying } = await fx.superuserDb.run(
      async (trx) => {
        await sql`select from platform.account where id = ${account.id} for update`.execute(trx);
        const started: Promise<Response> = postVerify(fx.api, CCI_HOST, cookie, code).then(
          (response) => response,
        );
        await waitForUpdateWaiting('mfa_last_step');
        await sql`update platform.account set mfa_secret_enc = ${replacement} where id = ${account.id}`.execute(
          trx,
        );
        return { verifying: started };
      },
      { actor: TEST_ACTOR },
    );
    const response = await verifying;
    expect(response.status).toBe(401);
    expect(bodyOf(response)).toEqual(MFA_FAILED);
    // Nothing was confirmed or spent, and the new secret stands.
    expect(await accountMfa(fx, account)).toEqual({
      secretEnc: replacement,
      enrolledAt: null,
      lastStep: null,
    });
    expect(await sessionVerified(cookie)).toBe(false);
  });
});
