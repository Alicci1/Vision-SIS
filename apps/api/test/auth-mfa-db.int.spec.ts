// The database's own guards on an account's multi-factor columns, which hold against any SQL the app role can send,
// and the global audit log of enrolment and accepted codes. A trigger refuses, for every role but the table's owner:
// replacing the secret once enrolment is confirmed, clearing or changing the confirmation, and moving the last
// accepted step back or to null. A future reset of multi-factor sign-in will run as the owner, in a database function
// that also ends the account's sessions. A check refuses a confirmed enrolment without a secret, for every role.
import { sql, type Updateable } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PlatformAccount } from '../src/platform/db/generated/db';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import {
  CCI_HOST,
  createAccount,
  createMember,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { query } from './helpers/db';
import { accountMfa, codeAt, enroll, postVerify, setMfaRequired, STEP_MS } from './helpers/mfa';
import { TEST_ACTOR } from './helpers/tenancy';

type AccountUpdate = Updateable<PlatformAccount>;

const ENROLLED_AT = new Date('2026-12-01T08:00:00.000Z');
const LATER = new Date('2026-12-02T08:00:00.000Z');
// Invented stand-ins for sealed secrets: the database never reads them.
const SEALED = 'v1.invented-sealed-secret';
const OTHER_SEALED = 'v1.another-invented-sealed-secret';
const LAST_STEP = 100;
const SECRET_CHANGE_REFUSED = /^mfa secret cannot change once enrolment is confirmed$/;
const ENROLMENT_CHANGE_REFUSED = /^mfa enrolment cannot be cleared or changed$/;
const STEP_BACK_REFUSED = /^mfa last step cannot go back$/;
const ENROLLED_WITHOUT_SECRET = /violates check constraint "account_mfa_enrolled_with_secret"/;

// Each update the trigger refuses on an account whose enrolment is confirmed.
const REFUSALS: [string, AccountUpdate, RegExp][] = [
  ['replaces the secret', { mfa_secret_enc: OTHER_SEALED }, SECRET_CHANGE_REFUSED],
  ['clears the confirmation', { mfa_enrolled_at: null }, ENROLMENT_CHANGE_REFUSED],
  ['changes the confirmation', { mfa_enrolled_at: LATER }, ENROLMENT_CHANGE_REFUSED],
  ['moves the last step back', { mfa_last_step: String(LAST_STEP - 1) }, STEP_BACK_REFUSED],
  ['clears the last step', { mfa_last_step: null }, STEP_BACK_REFUSED],
];

const logEntriesSchema = z.array(z.object({ entry: z.string() }));

describe('multi-factor columns in the database', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Updates the account as the app role through SystemDb, recorded as system:test. */
  async function asApp(account: TestAccount, update: AccountUpdate): Promise<void> {
    await fx.systemDb.run(
      async (trx) => {
        await trx
          .updateTable('platform.account')
          .set(update)
          .where('id', '=', account.id)
          .execute();
      },
      { actor: TEST_ACTOR },
    );
  }

  /** Updates the account as the superuser, or as the table's owner, recorded as system:test. */
  async function asSuperuser(
    account: TestAccount,
    update: AccountUpdate,
    role: 'superuser' | 'owner',
  ): Promise<void> {
    await fx.superuserDb.run(
      async (trx) => {
        if (role === 'owner') {
          await sql`set local role visionsis_migrator`.execute(trx);
        }
        await trx
          .updateTable('platform.account')
          .set(update)
          .where('id', '=', account.id)
          .execute();
      },
      { actor: TEST_ACTOR },
    );
  }

  /** An account whose enrolment is confirmed, set up by the table's owner. */
  async function enrolledAccount(): Promise<TestAccount> {
    const account = await createAccount(fx);
    await asSuperuser(
      account,
      { mfa_secret_enc: SEALED, mfa_enrolled_at: ENROLLED_AT, mfa_last_step: String(LAST_STEP) },
      'owner',
    );
    return account;
  }

  it.each(REFUSALS)(
    'refuses the app role an update that %s once enrolment is confirmed',
    async (_name, update, refusal) => {
      const account = await enrolledAccount();
      const before = await accountMfa(fx, account);
      await expect(asApp(account, update)).rejects.toThrow(refusal);
      expect(await accountMfa(fx, account)).toEqual(before);
    },
  );

  it.each(REFUSALS)(
    'refuses the superuser, who is not the owner, an update that %s',
    async (_name, update, refusal) => {
      const account = await enrolledAccount();
      await expect(asSuperuser(account, update, 'superuser')).rejects.toThrow(refusal);
    },
  );

  it.each(REFUSALS)('lets the table owner make an update that %s', async (_name, update) => {
    const account = await enrolledAccount();
    const before = await accountMfa(fx, account);
    await asSuperuser(account, update, 'owner');
    expect(await accountMfa(fx, account)).not.toEqual(before);
  });

  it('lets the app role replace a pending secret, confirm it, and move the last step forward', async () => {
    const account = await createAccount(fx);
    await asApp(account, { mfa_secret_enc: SEALED });
    await asApp(account, { mfa_secret_enc: OTHER_SEALED });
    await asApp(account, { mfa_enrolled_at: ENROLLED_AT, mfa_last_step: String(LAST_STEP) });
    await asApp(account, { mfa_last_step: String(LAST_STEP + 1) });
    // Writing the values the row already holds changes nothing, so nothing is refused.
    await asApp(account, {
      mfa_secret_enc: OTHER_SEALED,
      mfa_enrolled_at: ENROLLED_AT,
      mfa_last_step: String(LAST_STEP + 1),
    });
    expect(await accountMfa(fx, account)).toEqual({
      secretEnc: OTHER_SEALED,
      enrolledAt: ENROLLED_AT,
      lastStep: LAST_STEP + 1,
    });
  });

  it('refuses a confirmed enrolment without a secret, for every role', async () => {
    const account = await createAccount(fx);
    await expect(asApp(account, { mfa_enrolled_at: ENROLLED_AT })).rejects.toThrow(
      ENROLLED_WITHOUT_SECRET,
    );
    await expect(asSuperuser(account, { mfa_enrolled_at: ENROLLED_AT }, 'owner')).rejects.toThrow(
      ENROLLED_WITHOUT_SECRET,
    );
    const enrolled = await enrolledAccount();
    await expect(asSuperuser(enrolled, { mfa_secret_enc: null }, 'owner')).rejects.toThrow(
      ENROLLED_WITHOUT_SECRET,
    );
  });

  it('records enrolment and each accepted code in the global log under the account, never the secret', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    const first = await enroll(fx.api, CCI_HOST, cookie);
    const firstSealed = (await accountMfa(fx, ada)).secretEnc;
    const second = await enroll(fx.api, CCI_HOST, cookie);
    const secondSealed = (await accountMfa(fx, ada)).secretEnc;
    await postVerify(fx.api, CCI_HOST, cookie, codeAt(second.secret, fx.clock.now())).expect(204);
    const step = Math.floor(fx.clock.now().getTime() / STEP_MS);
    const actor = `account:${ada.id}`;
    const changes = await loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, 'platform.account', ada.id);
    expect(
      changes.map((c) => [
        c.action,
        c.actor,
        c.secret_columns_changed,
        c.new_row?.['mfa_enrolled_at'] !== null,
        c.new_row?.['mfa_last_step'],
      ]),
    ).toEqual([
      ['insert', TEST_ACTOR, ['password_hash'], false, null],
      ['update', actor, ['mfa_secret_enc'], false, null],
      ['update', actor, ['mfa_secret_enc'], false, null],
      // One entry for the accepted code, which also confirmed the enrolment.
      ['update', actor, [], true, step],
    ]);
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select to_jsonb(g)::text as entry from audit.global_change_log g
       union all
       select to_jsonb(t)::text from audit.change_log t`,
    );
    const stored = logEntriesSchema
      .parse(rows)
      .map((row) => row.entry)
      .join('\n');
    expect(stored).toContain(ada.id);
    const sealedParts = [firstSealed, secondSealed].flatMap((sealed) =>
      sealed === null ? [] : [sealed, ...sealed.split('.').slice(1)],
    );
    expect(sealedParts).toHaveLength(6);
    for (const secret of [first.secret, second.secret, first.otpauthUrl, second.otpauthUrl]) {
      expect(stored).not.toContain(secret);
    }
    for (const part of sealedParts) {
      expect(stored).not.toContain(part);
    }
  });
});
