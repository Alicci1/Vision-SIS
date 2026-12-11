// pnpm api operator:issue-password-link --slug <s> --email <e>. A new one-time password setup link for an active member
// of the school who has no password yet: the first link expired, was lost, or was never seen. It connects as the table
// owner and records its writes as system:issue-password-link. Issuing a link, by this command or by
// operator:create-institution, ends every link the account had that was still unused: an account has one live link.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyOf } from './helpers/app';
import {
  addMembership,
  createAccount,
  createMember,
  postSignIn,
  sha256,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { postPasswordSetup } from './helpers/operator';
import {
  createSchool,
  issuePasswordLink,
  setupLinksOf,
  setupTokenOf,
  type CliRun,
} from './helpers/operator-cli';
import { seedInstitution, type TestInstitution } from './helpers/tenancy';

const ACTOR = 'system:issue-password-link';
const PASSWORD = 'an invented linden passphrase';
const INVALID = {
  error: 'password_setup_invalid',
  message: 'This password setup link is not valid. Ask for a new one.',
};
const setupRowSchema = z.object({ id: z.uuid(), usedAt: z.date().nullable() });

describe('operator:issue-password-link', () => {
  let fx: AuthFixture;
  let linden: TestInstitution;

  beforeAll(async () => {
    fx = await startAuthFixture();
    linden = await seedInstitution(fx.systemDb, { slug: 'linden' });
  });

  afterAll(async () => {
    await fx.close();
  });

  async function setupRowOf(token: string): Promise<z.infer<typeof setupRowSchema>> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select id, used_at as "usedAt" from platform.password_setup where token_hash = $1',
      [sha256(token)],
    );
    return setupRowSchema.parse(rows[0]);
  }

  async function setupRowCount(accountId: string): Promise<unknown[]> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from platform.password_setup where account_id = $1',
      [accountId],
    );
    return rows;
  }

  function expectRefused(result: CliRun, reason: RegExp): void {
    expect(result.exitCode).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join('\n')).toMatch(reason);
    expect(result.err.join('\n')).toMatch(/No link was issued/);
  }

  it('issues a new link to a member with no password, and the earlier link stops working', async () => {
    const member = await createMember(fx, [linden], { password: null });
    const first = setupTokenOf(
      await issuePasswordLink(fx, 'linden', member.email),
      'linden.test.local',
    );
    const issued = await issuePasswordLink(fx, 'linden', `  ${member.email.toUpperCase()} `);
    expect([issued.exitCode, issued.err]).toEqual([0, []]);
    const second = setupTokenOf(issued, 'linden.test.local');
    // The earlier link was ended when the new one was issued, by the same command.
    const ended = await setupRowOf(first);
    expect(ended.usedAt).toEqual(fx.clock.now());
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select action, actor, secret_columns_changed as secrets from audit.global_change_log
       where table_name = 'platform.password_setup' and row_id = $1 order by seq`,
      [ended.id],
    );
    expect(rows).toEqual([
      { action: 'insert', actor: ACTOR, secrets: ['token_hash'] },
      { action: 'update', actor: ACTOR, secrets: [] },
    ]);
    const refused = await postPasswordSetup(fx.api, 'linden.test.local', {
      token: first,
      password: PASSWORD,
    }).expect(400);
    expect(bodyOf(refused)).toEqual(INVALID);
    await postPasswordSetup(fx.api, 'linden.test.local', {
      token: second,
      password: PASSWORD,
    }).expect(204);
    await postSignIn(fx.api, 'linden.test.local', member.email, PASSWORD).expect(200);
  });

  it('refuses an account that already has a password', async () => {
    const member = await createMember(fx, [linden]);
    expectRefused(await issuePasswordLink(fx, 'linden', member.email), /already has a password/);
    expect(await setupRowCount(member.id)).toEqual([{ n: 0 }]);
  });

  it('refuses an account that is not an active member of the school', async () => {
    const outsider = await createMember(fx, [fx.cci], { password: null });
    expectRefused(
      await issuePasswordLink(fx, 'linden', outsider.email),
      /not an active member of linden/,
    );
    const suspended = await createAccount(fx, { password: null });
    await addMembership(fx, suspended, linden, 'suspended');
    expectRefused(
      await issuePasswordLink(fx, 'linden', suspended.email),
      /not an active member of linden/,
    );
    for (const account of [outsider, suspended]) {
      expect(await setupRowCount(account.id)).toEqual([{ n: 0 }]);
    }
  });

  it('refuses an unknown slug and an unknown email', async () => {
    const member = await createMember(fx, [linden], { password: null });
    expectRefused(
      await issuePasswordLink(fx, 'nowhere', member.email),
      /no institution has the slug nowhere/,
    );
    expectRefused(
      await issuePasswordLink(fx, 'linden', 'nobody.at.all@example.test'),
      /no account has the email nobody\.at\.all@example\.test/,
    );
    expect(await setupRowCount(member.id)).toEqual([{ n: 0 }]);
  });

  it("ends an administrator's earlier link when another school is created for them", async () => {
    const adminEmail = 'head@rowan-and-yew.test';
    const rowan = await createSchool(fx, { slug: 'rowan', adminEmail });
    const first = setupTokenOf(rowan, 'rowan.test.local');
    const yew = await createSchool(fx, { slug: 'yew', adminEmail });
    expect(setupLinksOf(yew, 'yew.test.local')).toHaveLength(1);
    const second = setupTokenOf(yew, 'yew.test.local');
    expect((await setupRowOf(first)).usedAt).toEqual(fx.clock.now());
    const refused = await postPasswordSetup(fx.api, 'rowan.test.local', {
      token: first,
      password: PASSWORD,
    }).expect(400);
    expect(bodyOf(refused)).toEqual(INVALID);
    await postPasswordSetup(fx.api, 'yew.test.local', { token: second, password: PASSWORD }).expect(
      204,
    );
    for (const host of ['rowan.test.local', 'yew.test.local']) {
      await postSignIn(fx.api, host, adminEmail, PASSWORD).expect(200);
    }
  });
});
