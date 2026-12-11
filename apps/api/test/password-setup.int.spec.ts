// One-time password setup. The operator commands give a person with no password a link with a random token in its
// fragment; the page posts the token with the chosen password here. A token works once, for 24 hours, and only while
// the account still has no password; every token that does not work gets one answer. The password must follow the
// policy, and setting it ends the account's sessions at every school. The table keeps only the token's SHA-256, and
// neither audit log ever holds the token or its hash. Links that meet: password-setup-links.int.spec.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor } from '../src/platform/actor';
import { AccountNotFoundError, PasswordPolicyError } from '../src/platform/auth/account-errors';
import { parseSessionEpoch } from '../src/platform/auth/session-epoch';
import { SessionService } from '../src/platform/auth/session.service';
import { parseAccountId } from '../src/platform/ids';
import { errorSummary, membershipIdOf } from './helpers/access';
import { bodyOf } from './helpers/app';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import {
  CCI_HOST,
  createAccount,
  createMember,
  getMe,
  OAK_HOST,
  SESSION_COOKIE,
  setCookiesOf,
  sha256,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { query } from './helpers/db';
import { expectSignedIn } from './helpers/sign-in';
import { issueSetupToken, postPasswordSetup, SETUP_LIFETIME_MS } from './helpers/operator';
import { TEST_ACTOR, type TestInstitution } from './helpers/tenancy';

const INVALID = {
  error: 'password_setup_invalid',
  message: 'This password setup link is not valid. Ask for a new one.',
};
const NEW_PASSWORD = 'an invented new passphrase';
const setupRowSchema = z.object({ id: z.uuid(), usedAt: z.date().nullable() });
const epochSchema = z.object({ epoch: z.string() });

describe('password setup', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Issues a setup token for the account as the operator commands do, valid for 24 hours by the app clock. */
  async function issueToken(account: TestAccount): Promise<string> {
    return issueSetupToken(fx, account);
  }

  /**
   * Starts a session for the member at the school as single sign-on does, without any password, and returns its Cookie
   * header: the sessions an account with no password can have.
   */
  async function sessionWithoutPassword(
    account: TestAccount,
    institution: TestInstitution,
  ): Promise<string> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select session_epoch::text as epoch from platform.account where id = $1',
      [account.id],
    );
    const token = await fx.app.get(SessionService).start({
      institutionId: institution.id,
      accountId: account.id,
      accountEpoch: parseSessionEpoch(epochSchema.parse(rows[0]).epoch),
      authMethod: 'oidc',
      mfaVerified: false,
      standing: { kind: 'member', membershipId: await membershipIdOf(fx, account, institution) },
    });
    return `${SESSION_COOKIE}=${token}`;
  }

  async function setupRow(token: string): Promise<z.infer<typeof setupRowSchema>> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select id, used_at as "usedAt" from platform.password_setup where token_hash = $1',
      [sha256(token)],
    );
    return setupRowSchema.parse(rows[0]);
  }

  /** A member of CCI with no password yet, and a token to set one. */
  async function newcomer(): Promise<{ readonly account: TestAccount; readonly token: string }> {
    const account = await createMember(fx, [fx.cci], { password: null });
    return { account, token: await issueToken(account) };
  }

  it('sets the password once with a valid token, and no session is started', async () => {
    const { account, token } = await newcomer();
    const response = await postPasswordSetup(fx.api, CCI_HOST, {
      token,
      password: NEW_PASSWORD,
    }).expect(204);
    expect(setCookiesOf(response)).toEqual([]);
    expect((await setupRow(token)).usedAt).toEqual(fx.clock.now());
    await expectSignedIn(fx, CCI_HOST, { ...account, password: NEW_PASSWORD });
    const again = await postPasswordSetup(fx.api, CCI_HOST, {
      token,
      password: 'another passphrase',
    });
    expect(again.status).toBe(400);
    expect(bodyOf(again)).toEqual(INVALID);
    await expectSignedIn(fx, CCI_HOST, { ...account, password: NEW_PASSWORD });
  });

  it('gives one answer for an unknown, a malformed, a used and an expired token', async () => {
    const used = await newcomer();
    await postPasswordSetup(fx.api, CCI_HOST, { token: used.token, password: NEW_PASSWORD }).expect(
      204,
    );
    const expired = await newcomer();
    fx.clock.advance(SETUP_LIFETIME_MS);
    const tokens = [
      randomBytes(32).toString('base64url'),
      'not a token',
      used.token,
      expired.token,
    ];
    for (const token of tokens) {
      const response = await postPasswordSetup(fx.api, CCI_HOST, { token, password: NEW_PASSWORD });
      expect(response.status).toBe(400);
      expect(bodyOf(response)).toEqual(INVALID);
    }
    expect((await setupRow(expired.token)).usedAt).toBeNull();
  });

  it('checks the token before the password: a link that does not work is invalid whatever the password', async () => {
    const expired = await newcomer();
    fx.clock.advance(SETUP_LIFETIME_MS);
    const used = await newcomer();
    await postPasswordSetup(fx.api, CCI_HOST, { token: used.token, password: NEW_PASSWORD }).expect(
      204,
    );
    // An unused link, within its time, of an account whose password was set some other way.
    const passworded = await newcomer();
    await fx.accounts.changePassword(
      accountActor(passworded.account.id),
      passworded.account.id,
      NEW_PASSWORD,
    );
    const tokens = [
      randomBytes(32).toString('base64url'),
      'not a token',
      used.token,
      passworded.token,
      expired.token,
    ];
    // Every rule of the policy broken: too short, empty, too long, blank, an account's own email.
    const passwords = [
      'eleven char',
      '',
      'x'.repeat(129),
      ' \t'.repeat(8),
      expired.account.email,
      passworded.account.email,
    ];
    for (const token of tokens) {
      for (const password of passwords) {
        const response = await postPasswordSetup(fx.api, CCI_HOST, { token, password });
        expect([response.status, bodyOf(response)]).toEqual([400, INVALID]);
      }
    }
    expect((await setupRow(expired.token)).usedAt).toBeNull();
    expect((await setupRow(passworded.token)).usedAt).toBeNull();
  });

  it.each([
    ['11 characters', 'eleven char'],
    ['129 characters', 'x'.repeat(129)],
    ['only whitespace', ' \t'.repeat(8)],
  ])('refuses a password of %s and keeps the token', async (_label, password) => {
    const { account, token } = await newcomer();
    const response = await postPasswordSetup(fx.api, CCI_HOST, { token, password }).expect(400);
    expect(errorSummary(response)).toEqual({ error: 'password_policy', fields: ['password'] });
    expect((await setupRow(token)).usedAt).toBeNull();
    await postPasswordSetup(fx.api, CCI_HOST, { token, password: NEW_PASSWORD }).expect(204);
    await expectSignedIn(fx, CCI_HOST, { ...account, password: NEW_PASSWORD });
  });

  it("refuses the account's own email as its password, in any case", async () => {
    const account = await createMember(fx, [fx.cci], {
      password: null,
      email: 'long.enough.name@example.test',
    });
    const token = await issueToken(account);
    for (const password of [account.email, account.email.toUpperCase(), ` ${account.email} `]) {
      const response = await postPasswordSetup(fx.api, CCI_HOST, { token, password }).expect(400);
      expect(errorSummary(response)).toEqual({ error: 'password_policy', fields: ['password'] });
    }
    expect((await setupRow(token)).usedAt).toBeNull();
  });

  it('accepts 12 and 128 characters, counted as characters', async () => {
    // Twelve characters, of which four take two UTF-16 units each.
    for (const password of ['ab😀cd😀ef😀gh😀', 'y'.repeat(128)]) {
      const { account, token } = await newcomer();
      await postPasswordSetup(fx.api, CCI_HOST, { token, password }).expect(204);
      await expectSignedIn(fx, CCI_HOST, { ...account, password });
    }
  });

  it("ends the account's sessions at every school and records the change under the account, never the token", async () => {
    const ada = await createMember(fx, [fx.cci, fx.oak], { password: null });
    const sessions = [
      [CCI_HOST, await sessionWithoutPassword(ada, fx.cci)],
      [OAK_HOST, await sessionWithoutPassword(ada, fx.oak)],
    ] as const;
    for (const [host, cookie] of sessions) {
      await getMe(fx.api, host, cookie).expect(200);
    }
    const token = await issueToken(ada);
    await postPasswordSetup(fx.api, CCI_HOST, { token, password: NEW_PASSWORD }).expect(204);
    for (const [host, cookie] of sessions) {
      await getMe(fx.api, host, cookie).expect(401);
    }
    const row = await setupRow(token);
    const setupChanges = await loggedChanges(
      fx.testDb.adminUrl,
      GLOBAL_LOG,
      'platform.password_setup',
      row.id,
    );
    expect(setupChanges.map((c) => [c.action, c.actor, c.secret_columns_changed])).toEqual([
      ['insert', TEST_ACTOR, ['token_hash']],
      ['update', accountActor(ada.id), []],
    ]);
    const accountChanges = await loggedChanges(
      fx.testDb.adminUrl,
      GLOBAL_LOG,
      'platform.account',
      ada.id,
    );
    expect(accountChanges.at(-1)).toMatchObject({
      action: 'update',
      actor: accountActor(ada.id),
      secret_columns_changed: ['password_hash'],
    });
    const stored = JSON.stringify([setupChanges, accountChanges]);
    const hash = sha256(token);
    for (const form of [token, hash.toString('hex'), hash.toString('base64')]) {
      expect(stored).not.toContain(form);
    }
  });

  it('refuses a body that is not a token and a password', async () => {
    const { token } = await newcomer();
    for (const body of [
      { token },
      { password: NEW_PASSWORD },
      { token, password: NEW_PASSWORD, email: 'someone@example.test' },
      { token: 7, password: NEW_PASSWORD },
    ]) {
      const response = await postPasswordSetup(fx.api, CCI_HOST, body).expect(400);
      expect(errorSummary(response).error).toBe('validation_failed');
    }
    expect((await setupRow(token)).usedAt).toBeNull();
  });

  it('changes a password through AccountService only under the policy, and names an unknown account', async () => {
    const ada = await createAccount(fx);
    const actor = accountActor(ada.id);
    await expect(fx.accounts.changePassword(actor, ada.id, 'too short')).rejects.toBeInstanceOf(
      PasswordPolicyError,
    );
    await expect(fx.accounts.changePassword(actor, ada.id, ada.email)).rejects.toMatchObject({
      failure: 'same_as_email',
    });
    await expect(
      fx.accounts.changePassword(TEST_ACTOR, parseAccountId(randomUUID()), NEW_PASSWORD),
    ).rejects.toBeInstanceOf(AccountNotFoundError);
    await fx.accounts.changePassword(actor, ada.id, NEW_PASSWORD);
  });
});
