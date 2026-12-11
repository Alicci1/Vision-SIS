// The operator commands and accounts that already exist. operator:create-institution reuses the account that has the
// administrator's email, unless it is an operator's, and issues a password setup link only to an account with no
// password: a link never replaces a password. operator:reset-mfa clears a lost second factor as the table owner, in one
// transaction recorded as system:reset-mfa, and ends every session of the account at every school.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GLOBAL_LOG, loggedChanges, loggedColumns } from './helpers/audit-log';
import {
  CCI_HOST,
  createAccount,
  createMember,
  getMe,
  OAK_HOST,
  postSignIn,
  signIn,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { accountMfa, codeAt, enrollAndConfirm, postVerify, STEP_MS } from './helpers/mfa';
import { createOperator, postPasswordSetup } from './helpers/operator';
import { createSchool, runCli, setupLinksOf, setupTokenOf } from './helpers/operator-cli';

const RESET_ACTOR = 'system:reset-mfa';
const PASSWORD = 'an invented first passphrase';
const passwordHashSchema = z.object({ passwordHash: z.string().nullable() });

describe('operator commands and existing accounts', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  async function passwordHashOf(accountId: string): Promise<string | null> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select password_hash as "passwordHash" from platform.account where id = $1',
      [accountId],
    );
    return passwordHashSchema.parse(rows[0]).passwordHash;
  }

  async function setupRowCount(accountId: string): Promise<unknown[]> {
    return (
      await query(
        fx.testDb.adminUrl,
        'select count(*)::int as n from platform.password_setup where account_id = $1',
        [accountId],
      )
    ).rows;
  }

  it('reuses an account that has a password, ignoring case, and issues it no link', async () => {
    const existing = await createAccount(fx, { email: 'reuse.me@example.test' });
    const hashBefore = await passwordHashOf(existing.id);
    const result = await createSchool(fx, { slug: 'cedar', adminEmail: 'REUSE.me@Example.test' });
    expect([result.exitCode, result.err]).toEqual([0, []]);
    expect(result.out.join('\n')).toMatch(/signs in with their existing password/);
    expect(setupLinksOf(result, 'cedar.test.local')).toEqual([]);
    expect(result.out.join('\n')).not.toMatch(/#token=/);
    expect(await setupRowCount(existing.id)).toEqual([{ n: 0 }]);
    expect(
      (
        await query(
          fx.testDb.adminUrl,
          `select m.account_id from platform.membership m
           join platform.institution i on i.id = m.institution_id where i.slug = 'cedar'`,
        )
      ).rows,
    ).toEqual([{ account_id: existing.id }]);
    // The password is the one it had, and signs the administrator in at the new school.
    expect(await passwordHashOf(existing.id)).toBe(hashBefore);
    await postSignIn(fx.api, 'cedar.test.local', existing.email, existing.password).expect(200);
  });

  it('issues a link to a reused account that never set a password', async () => {
    const existing = await createAccount(fx, { email: 'never.set@example.test', password: null });
    const result = await createSchool(fx, { slug: 'poplar', adminEmail: existing.email });
    expect([result.exitCode, result.err]).toEqual([0, []]);
    expect(await setupRowCount(existing.id)).toEqual([{ n: 1 }]);
    await postPasswordSetup(fx.api, 'poplar.test.local', {
      token: setupTokenOf(result, 'poplar.test.local'),
      password: PASSWORD,
    }).expect(204);
    await postSignIn(fx.api, 'poplar.test.local', existing.email, PASSWORD).expect(200);
  });

  it("refuses an operator's account as a school's administrator, and writes nothing", async () => {
    const operator = await createOperator(fx);
    const count = 'select count(*)::int as n from audit.global_change_log';
    const before = (await query(fx.testDb.adminUrl, count)).rows;
    const result = await createSchool(fx, { slug: 'holly', adminEmail: operator.email });
    expect(result.exitCode).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join('\n')).toMatch(/is an operator account/);
    expect(
      (await query(fx.testDb.adminUrl, "select id from platform.institution where slug = 'holly'"))
        .rows,
    ).toEqual([]);
    expect((await query(fx.testDb.adminUrl, count)).rows).toEqual(before);
    expect(await setupRowCount(operator.id)).toEqual([{ n: 0 }]);
  });

  it('resets a lost second factor and ends every session at every school', async () => {
    const ada = await createMember(fx, [fx.cci, fx.oak]);
    const atCci = await signIn(fx.api, CCI_HOST, ada);
    const enrolment = await enrollAndConfirm(fx, CCI_HOST, atCci);
    const atOak = await signIn(fx.api, OAK_HOST, ada);
    await postVerify(fx.api, OAK_HOST, atOak, codeAt(enrolment.secret, fx.clock.now())).expect(204);
    fx.clock.advance(STEP_MS);
    for (const [host, cookie] of [
      [CCI_HOST, atCci],
      [OAK_HOST, atOak],
    ] as const) {
      await getMe(fx.api, host, cookie).expect(200);
    }
    const secretBefore = (await accountMfa(fx, ada)).secretEnc;

    const result = await runCli(fx, ['operator:reset-mfa', '--email', ada.email.toUpperCase()]);
    expect([result.exitCode, result.err]).toEqual([0, []]);

    expect(await accountMfa(fx, ada)).toEqual({
      secretEnc: null,
      enrolledAt: null,
      lastStep: null,
    });
    for (const [host, cookie] of [
      [CCI_HOST, atCci],
      [OAK_HOST, atOak],
    ] as const) {
      await getMe(fx.api, host, cookie).expect(401);
    }
    // The password still signs in, and the account enrols again: enrolling is no longer refused as already done.
    const renewed = await signIn(fx.api, CCI_HOST, ada);
    await enrollAndConfirm(fx, CCI_HOST, renewed);
    await getMe(fx.api, CCI_HOST, renewed).expect(200);

    const resets = (
      await loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, 'platform.account', ada.id)
    ).filter((change) => change.actor === RESET_ACTOR);
    expect(resets).toHaveLength(1);
    const [reset] = resets;
    expect(reset?.action).toBe('update');
    expect(reset?.secret_columns_changed).toEqual(['mfa_secret_enc']);
    expect(reset === undefined ? [] : loggedColumns(reset)).not.toContain('mfa_secret_enc');
    expect(reset?.new_row).toMatchObject({ mfa_enrolled_at: null, mfa_last_step: null });
    expect(secretBefore).not.toBeNull();
    expect(reset?.stored).not.toContain(secretBefore ?? '');
  });

  it('refuses an unknown email, changing nothing', async () => {
    const before = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from audit.global_change_log',
    );
    const result = await runCli(fx, ['operator:reset-mfa', '--email', 'nobody.here@example.test']);
    expect(result.exitCode).not.toBe(0);
    expect(result.out).toEqual([]);
    expect(result.err.join('\n')).toMatch(/no account has the email nobody\.here@example\.test/);
    const after = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from audit.global_change_log',
    );
    expect(after.rows).toEqual(before.rows);
  });
});
