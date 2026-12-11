// Ending an account's sessions at every school. Sessions are row-protected per school, so code at one school cannot
// see the account's sessions at another. Instead the global account carries session_epoch, a counter that only goes
// up, and every session records the counter as its sign-in read it, together with the password hash it checked. A
// password change, endAllSessions and disabling the account each add one, so every request, at every school, refuses
// a session whose counter is behind: also one whose sign-in was still checking the old password when the change
// committed. The global log records each change. A sign-in lockout does not end sessions, or anyone could sign a
// person out by guessing wrong. The test clock never moves here: the order comes from the counter, not from time.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor, type Actor } from '../src/platform/actor';
import type { AccountService } from '../src/platform/auth/account.service';
import type { Tx } from '../src/platform/db/types';
import { parseAccountId, type AccountId } from '../src/platform/ids';
import { bodyOf } from './helpers/app';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import {
  CCI_HOST,
  createMember,
  getMe,
  OAK_HOST,
  sessionTokenOf,
  sha256,
  signIn,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { expectRefused, failTimes, FAILURES_TO_LOCK } from './helpers/sign-in';
import { TEST_ACTOR } from './helpers/tenancy';

const UNAUTHORIZED = { error: 'unauthorized', message: 'Unauthorized' };
const NEW_PASSWORD = 'a new passphrase';
const epochRowSchema = z.object({ epoch: z.number() });

type AccountChange = (accounts: AccountService, actor: Actor, id: AccountId) => Promise<void>;
const ACCOUNT_CHANGES: [string, AccountChange][] = [
  ['endAllSessions', (accounts, actor, id) => accounts.endAllSessions(actor, id)],
  ['changePassword', (accounts, actor, id) => accounts.changePassword(actor, id, NEW_PASSWORD)],
  ['setStatus', (accounts, actor, id) => accounts.setStatus(actor, id, 'disabled')],
];

// The ways to end sessions that leave the password as it was.
const ENDINGS_KEEPING_THE_PASSWORD: [string, AccountChange][] = [
  ['endAllSessions', (accounts, actor, id) => accounts.endAllSessions(actor, id)],
  [
    'disabling the account and enabling it again',
    async (accounts, actor, id) => {
      await accounts.setStatus(actor, id, 'disabled');
      await accounts.setStatus(actor, id, 'active');
    },
  ],
];

describe('ending sessions at every school', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Expects the session refused with the same 401 as any other bad session. */
  async function expectSignedOut(host: string, cookieHeader: string): Promise<void> {
    await getMe(fx.api, host, cookieHeader)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNAUTHORIZED);
      });
  }

  async function readEpoch(statement: string, value: unknown): Promise<number> {
    const { rows } = await query(fx.testDb.adminUrl, statement, [value]);
    return epochRowSchema.parse(rows[0]).epoch;
  }

  /** The account's session counter now. */
  async function accountEpoch(id: AccountId): Promise<number> {
    return readEpoch('select session_epoch::int as epoch from platform.account where id = $1', id);
  }

  /** The counter the session recorded when it began. */
  async function sessionEpoch(cookieHeader: string): Promise<number> {
    return readEpoch(
      'select account_epoch::int as epoch from platform.session where token_hash = $1',
      sha256(sessionTokenOf(cookieHeader)),
    );
  }

  it('ends sessions at every school when the password changes', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const atCci = await signIn(fx.api, CCI_HOST, dual);
    const atOak = await signIn(fx.api, OAK_HOST, dual);
    // Done while working at CCI.
    await fx.accounts.changePassword(accountActor(dual.id), dual.id, NEW_PASSWORD);
    await expectSignedOut(OAK_HOST, atOak);
    await expectSignedOut(CCI_HOST, atCci);
    await expectRefused(fx, OAK_HOST, dual.email, dual.password);
    // The new password works.
    const renewed = { ...dual, password: NEW_PASSWORD };
    for (const host of [OAK_HOST, CCI_HOST]) {
      await getMe(fx.api, host, await signIn(fx.api, host, renewed)).expect(200);
    }
  });

  // The reviewer's race: the sign-in has read the old hash and is checking the password when the change commits.
  it('refuses the session of a sign-in that checked the old password while the password changed', async () => {
    const ada = await createMember(fx, [fx.cci]);
    fx.hasher.duringNextCheck(() =>
      fx.accounts.changePassword(accountActor(ada.id), ada.id, NEW_PASSWORD),
    );
    // The old password was right when the sign-in read the account, so the sign-in itself succeeds.
    const inFlight = await signIn(fx.api, CCI_HOST, ada);
    await expectSignedOut(CCI_HOST, inFlight);
    await getMe(
      fx.api,
      CCI_HOST,
      await signIn(fx.api, CCI_HOST, { ...ada, password: NEW_PASSWORD }),
    ).expect(200);
  });

  it.each(ENDINGS_KEEPING_THE_PASSWORD)(
    'refuses the session of a sign-in that was checking the password during %s',
    async (_name, end) => {
      const ada = await createMember(fx, [fx.cci]);
      fx.hasher.duringNextCheck(() => end(fx.accounts, TEST_ACTOR, ada.id));
      const inFlight = await signIn(fx.api, CCI_HOST, ada);
      await expectSignedOut(CCI_HOST, inFlight);
      await getMe(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, ada)).expect(200);
    },
  );

  it('ends sessions everywhere on endAllSessions, and a disabled account is refused at every school', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const cciBefore = await signIn(fx.api, CCI_HOST, dual);
    const oakBefore = await signIn(fx.api, OAK_HOST, dual);
    await fx.accounts.endAllSessions(accountActor(dual.id), dual.id);
    await expectSignedOut(CCI_HOST, cciBefore);
    await expectSignedOut(OAK_HOST, oakBefore);
    // The password is unchanged, so signing in again works at both schools.
    const cciAfter = await signIn(fx.api, CCI_HOST, dual);
    const oakAfter = await signIn(fx.api, OAK_HOST, dual);
    await getMe(fx.api, CCI_HOST, cciAfter).expect(200);
    await getMe(fx.api, OAK_HOST, oakAfter).expect(200);
    await fx.accounts.setStatus(TEST_ACTOR, dual.id, 'disabled');
    await expectSignedOut(CCI_HOST, cciAfter);
    await expectSignedOut(OAK_HOST, oakAfter);
    await expectRefused(fx, CCI_HOST, dual.email, dual.password);
    await expectRefused(fx, OAK_HOST, dual.email, dual.password);
    const changes = await loggedChanges(
      fx.testDb.adminUrl,
      GLOBAL_LOG,
      'platform.account',
      dual.id,
    );
    expect(
      changes.map((c) => [
        c.action,
        c.actor,
        c.new_row?.['status'],
        c.new_row?.['session_epoch'],
        c.secret_columns_changed,
      ]),
    ).toEqual([
      ['insert', 'system:test', 'active', 0, ['password_hash']],
      ['update', `account:${dual.id}`, 'active', 1, []],
      ['update', 'system:test', 'disabled', 2, []],
    ]);
  });

  it('does not bring old sessions back when a disabled account is enabled again', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const old = await signIn(fx.api, CCI_HOST, ada);
    await fx.accounts.setStatus(TEST_ACTOR, ada.id, 'disabled');
    await fx.accounts.setStatus(TEST_ACTOR, ada.id, 'active');
    await expectSignedOut(CCI_HOST, old);
    await getMe(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, ada)).expect(200);
  });

  it('records the counter in each session, and moves it by one each time sessions end', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const first = await signIn(fx.api, CCI_HOST, ada);
    const counters = [await sessionEpoch(first), await accountEpoch(ada.id)];
    await fx.accounts.endAllSessions(accountActor(ada.id), ada.id);
    counters.push(await accountEpoch(ada.id));
    await fx.accounts.changePassword(accountActor(ada.id), ada.id, NEW_PASSWORD);
    counters.push(await accountEpoch(ada.id));
    await fx.accounts.setStatus(TEST_ACTOR, ada.id, 'disabled');
    counters.push(await accountEpoch(ada.id));
    // Enabling ends nothing.
    await fx.accounts.setStatus(TEST_ACTOR, ada.id, 'active');
    counters.push(await accountEpoch(ada.id));
    const latest = await signIn(fx.api, CCI_HOST, { ...ada, password: NEW_PASSWORD });
    counters.push(await sessionEpoch(latest));
    expect(counters).toEqual([0, 0, 1, 2, 3, 3, 3]);
  });

  it('refuses a session begun before the end and accepts one begun after, at the same moment', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const before = await signIn(fx.api, CCI_HOST, ada);
    await fx.accounts.endAllSessions(accountActor(ada.id), ada.id);
    const after = await signIn(fx.api, CCI_HOST, ada);
    await expectSignedOut(CCI_HOST, before);
    await getMe(fx.api, CCI_HOST, after).expect(200);
  });

  // Two guards. The app role may not write the counter at all (Ali's decision), and the trigger refuses a decrease
  // even from the table's owner, which the role's privileges do not limit.
  it('refuses to move the counter back, which would bring ended sessions back', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const old = await signIn(fx.api, CCI_HOST, ada);
    await fx.accounts.endAllSessions(accountActor(ada.id), ada.id);
    async function lowerCounter(trx: Tx): Promise<void> {
      await trx
        .updateTable('platform.account')
        .set({ session_epoch: '0' })
        .where('id', '=', ada.id)
        .execute();
    }
    await expect(fx.systemDb.run(lowerCounter, { actor: TEST_ACTOR })).rejects.toThrow(
      /permission denied|session epoch cannot go down/,
    );
    // As the owner, with an actor the audit trigger accepts, so only the never-decrease trigger is left to refuse.
    await expect(
      fx.superuserDb.run(
        async (trx) => {
          await sql`set local role visionsis_migrator`.execute(trx);
          await lowerCounter(trx);
        },
        { actor: TEST_ACTOR },
      ),
    ).rejects.toThrow(/^session epoch cannot go down$/);
    expect(await accountEpoch(ada.id)).toBe(1);
    await expectSignedOut(CCI_HOST, old);
  });

  it('does not end sessions when wrong passwords lock the email', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await failTimes(fx, ada, FAILURES_TO_LOCK);
    await expectRefused(fx, CCI_HOST, ada.email, ada.password);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    // The lock lives with the sign-in counters: the account row, and its session counter, did not change.
    expect(await accountEpoch(ada.id)).toBe(0);
    const changes = await loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, 'platform.account', ada.id);
    expect(changes.map((c) => c.action)).toEqual(['insert']);
  });

  it.each(ACCOUNT_CHANGES)('%s refuses an account that does not exist', async (_name, change) => {
    await expect(change(fx.accounts, TEST_ACTOR, parseAccountId(randomUUID()))).rejects.toThrow(
      'Account not found',
    );
  });
});
