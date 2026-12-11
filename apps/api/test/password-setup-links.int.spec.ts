// Password setup links that meet: a link sets a password only while the account has none. Of two links outstanding at
// once (issued before a newer one could replace the older, or by two commands at the same moment), the first used sets
// the password and the other then answers like any link that does not work; so does a link once the password was set
// some other way. Of several uses of one link at the same moment, exactly one sets the password.
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor } from '../src/platform/actor';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  sha256,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { query } from './helpers/db';
import { issueSetupToken, postPasswordSetup } from './helpers/operator';
import { expectRefused, expectSignedIn } from './helpers/sign-in';

const INVALID = {
  error: 'password_setup_invalid',
  message: 'This password setup link is not valid. Ask for a new one.',
};
const FIRST_PASSWORD = 'the first invented passphrase';
const SECOND_PASSWORD = 'the second invented passphrase';
const RACERS = 8;
const POLL_INTERVAL_MS = 20;
const POLL_ATTEMPTS = 250;
const countSchema = z.object({ n: z.number() });
const hashRowSchema = z.object({ passwordHash: z.string().nullable() });
const usedRowSchema = z.object({ usedAt: z.date().nullable() });

describe('password setup links that meet', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  async function passwordHashOf(account: TestAccount): Promise<string | null> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select password_hash as "passwordHash" from platform.account where id = $1',
      [account.id],
    );
    return hashRowSchema.parse(rows[0]).passwordHash;
  }

  async function usedAtOf(token: string): Promise<Date | null> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select used_at as "usedAt" from platform.password_setup where token_hash = $1',
      [sha256(token)],
    );
    return usedRowSchema.parse(rows[0]).usedAt;
  }

  /** How many uses of a link wait for a row lock: one to set the password, the others behind the tokens it marked. */
  async function usesWaitingForLock(): Promise<number> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select count(*)::int as n from pg_stat_activity
       where wait_event_type = 'Lock'
         and (query like '%"platform"."password_setup"%' or query like '%app_api.change_account_password%')`,
    );
    return countSchema.parse(rows[0]).n;
  }

  /**
   * Posts every use at once while the account's row is held, and lets it go only when all of them wait for a lock: the
   * first to mark the tokens waits to set the password, and every other waits behind its marks. So the others meet the
   * first's marks every time, not only when the timing happens to make them overlap.
   */
  async function useAtOnce(
    bodies: readonly { token: string; password: string }[],
    account: TestAccount,
  ): Promise<Response[]> {
    // Returned inside an object: the transaction must end, letting the row go, before the uses can finish.
    const { uses } = await fx.superuserDb.run(async (trx) => {
      await sql`select from platform.account where id = ${account.id} for update`.execute(trx);
      const started = Promise.all(bodies.map((body) => postPasswordSetup(fx.api, CCI_HOST, body)));
      for (let attempt = 0; (await usesWaitingForLock()) < bodies.length; attempt += 1) {
        if (attempt === POLL_ATTEMPTS) {
          throw new Error(
            `Expected ${String(bodies.length)} uses of a setup link waiting for a lock`,
          );
        }
        await sleep(POLL_INTERVAL_MS);
      }
      return { uses: started };
    });
    return uses;
  }

  it('refuses a second outstanding link once the first has set the password', async () => {
    const ada = await createMember(fx, [fx.cci], { password: null });
    const first = await issueSetupToken(fx, ada);
    const second = await issueSetupToken(fx, ada);
    await postPasswordSetup(fx.api, CCI_HOST, { token: first, password: FIRST_PASSWORD }).expect(
      204,
    );
    const hash = await passwordHashOf(ada);
    expect(hash).not.toBeNull();
    // Using one link uses up every link of the account that was still outstanding.
    expect(await usedAtOf(second)).toEqual(fx.clock.now());
    const refused = await postPasswordSetup(fx.api, CCI_HOST, {
      token: second,
      password: SECOND_PASSWORD,
    }).expect(400);
    expect(bodyOf(refused)).toEqual(INVALID);
    expect(await passwordHashOf(ada)).toBe(hash);
    await expectSignedIn(fx, CCI_HOST, { ...ada, password: FIRST_PASSWORD });
    await expectRefused(fx, CCI_HOST, ada.email, SECOND_PASSWORD);
  });

  it('refuses a link once the password was set some other way, and keeps that password', async () => {
    const bea = await createMember(fx, [fx.cci], { password: null });
    const token = await issueSetupToken(fx, bea);
    await fx.accounts.changePassword(accountActor(bea.id), bea.id, FIRST_PASSWORD);
    const hash = await passwordHashOf(bea);
    const refused = await postPasswordSetup(fx.api, CCI_HOST, {
      token,
      password: SECOND_PASSWORD,
    }).expect(400);
    expect(bodyOf(refused)).toEqual(INVALID);
    expect(await passwordHashOf(bea)).toBe(hash);
    expect(await usedAtOf(token)).toBeNull();
    await expectSignedIn(fx, CCI_HOST, { ...bea, password: FIRST_PASSWORD });
  });

  it('lets exactly one of several uses of a link at the same moment set the password', async () => {
    const cy = await createMember(fx, [fx.cci], { password: null });
    const token = await issueSetupToken(fx, cy);
    const passwords = Array.from(
      { length: RACERS },
      (_, n) => `racing invented passphrase ${String(n)}`,
    );
    const responses = await useAtOnce(
      passwords.map((password) => ({ token, password })),
      cy,
    );
    const winners = passwords.filter((_, n) => responses[n]?.status === 204);
    expect(winners).toHaveLength(1);
    for (const response of responses.filter((r) => r.status !== 204)) {
      expect(response.status).toBe(400);
      expect(bodyOf(response)).toEqual(INVALID);
    }
    // The password is the one the use that got through set. Two of the others are tried, below the sign-in lock.
    const [winner = ''] = winners;
    await expectSignedIn(fx, CCI_HOST, { ...cy, password: winner });
    for (const password of passwords.filter((p) => p !== winner).slice(0, 2)) {
      await expectRefused(fx, CCI_HOST, cy.email, password);
    }
  });

  it('lets exactly one of two outstanding links used at the same moment set the password', async () => {
    const dee = await createMember(fx, [fx.cci], { password: null });
    const tokens = [await issueSetupToken(fx, dee), await issueSetupToken(fx, dee)];
    const passwords = [FIRST_PASSWORD, SECOND_PASSWORD];
    const responses = await useAtOnce(
      tokens.map((token, n) => ({ token, password: passwords[n] ?? '' })),
      dee,
    );
    expect(responses.map((r) => r.status).sort()).toEqual([204, 400]);
    const winner = responses[0]?.status === 204 ? FIRST_PASSWORD : SECOND_PASSWORD;
    await expectSignedIn(fx, CCI_HOST, { ...dee, password: winner });
    await expectRefused(
      fx,
      CCI_HOST,
      dee.email,
      winner === FIRST_PASSWORD ? SECOND_PASSWORD : FIRST_PASSWORD,
    );
  });
});
