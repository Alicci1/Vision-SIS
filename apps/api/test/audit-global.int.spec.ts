// The global audit log. One database trigger records every insert and update on every global table (a table without
// institution_id) in audit.global_change_log: who, when, and the row before and after, with the password hash and the
// multi-factor secret recorded only as changed. The app role can neither read nor write that log. Sessions and the
// sign-in counters are the written exceptions, with no audit rows at all.
// The enable functions and secret columns on any table: audit-functions.int.spec.ts. Ending sessions at every school:
// auth-end-sessions.int.spec.ts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor, systemActor } from '../src/platform/actor';
import { normaliseEmail } from '../src/platform/auth/email-key';
import {
  countLogged,
  GLOBAL_LOG,
  loggedChanges,
  loggedColumns,
  TENANT_LOG,
  type LoggedChange,
} from './helpers/audit-log';
import {
  CCI_HOST,
  createAccount,
  createMember,
  postSignOut,
  setAccountStatus,
  sha256,
  signIn,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { expectRefused } from './helpers/sign-in';
import { buildInstitution, seedInstitution, TEST_ACTOR } from './helpers/tenancy';

const NEW_PASSWORD = 'a new passphrase';
// An invented stand-in for an encrypted multi-factor secret.
const MFA_SECRET = 'invented-mfa-cipher-text';
const UNTRACKED_TABLES = ['platform.session', 'platform.sign_in_throttle'];
const NO_BREAK_SPACE = String.fromCodePoint(0x00a0);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const CYRILLIC_SMALL_A = String.fromCodePoint(0x0430);

const passwordHashRowSchema = z.object({ password_hash: z.string() });

/** An argon2id hash, and its salt and digest on their own: none of them may appear in a log. */
function hashParts(hash: string): string[] {
  return [hash, ...hash.split('$').slice(-2)];
}

describe('global audit log', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Runs SQL as visionsis_app on a fresh connection, outside TenantDb and SystemDb. */
  async function rawAppQuery(text: string): Promise<Record<string, unknown>[]> {
    return (await query(fx.testDb.url, text)).rows;
  }

  async function globalChanges(table: string, rowId: string): Promise<LoggedChange[]> {
    return loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, table, rowId);
  }

  async function passwordHashOf(accountId: string): Promise<string> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select password_hash from platform.account where id = $1',
      [accountId],
    );
    return passwordHashRowSchema.parse(rows[0]).password_hash;
  }

  it('records an account change in the global log with its actor', async () => {
    const operator = await createAccount(fx);
    const ada = await createAccount(fx, { actor: systemActor('test'), email: 'ada@example.test' });
    await fx.accounts.setStatus(accountActor(operator.id), ada.id, 'disabled');
    const changes = await globalChanges('platform.account', ada.id);
    expect(changes.map((e) => [e.action, e.actor])).toEqual([
      ['insert', 'system:test'],
      ['update', `account:${operator.id}`],
    ]);
    expect(changes[0]).toMatchObject({
      old_row: null,
      new_row: { id: ada.id, email: 'ada@example.test', status: 'active' },
    });
    expect(changes[1]).toMatchObject({
      old_row: { id: ada.id, status: 'active' },
      new_row: { id: ada.id, status: 'disabled' },
    });
  });

  it('records an institution change in the global log with its actor', async () => {
    const school = await seedInstitution(fx.systemDb, { name: 'Invented Elm School' });
    await fx.systemDb.run(
      (trx) =>
        trx
          .updateTable('platform.institution')
          .set({ custom_domain: 'sis.elm.example' })
          .where('id', '=', school.id)
          .execute(),
      { actor: systemActor('provisioning') },
    );
    const changes = await globalChanges('platform.institution', school.id);
    expect(
      changes.map((c) => [
        c.action,
        c.actor,
        c.old_row?.['custom_domain'],
        c.new_row?.['custom_domain'],
        c.secret_columns_changed,
      ]),
    ).toEqual([
      ['insert', 'system:test', undefined, null, []],
      ['update', 'system:provisioning', null, 'sis.elm.example', []],
    ]);
    expect(changes[0]?.new_row).toMatchObject({
      id: school.id,
      slug: school.slug,
      name: 'Invented Elm School',
    });
  });

  it('records that a password changed but never the hash', async () => {
    const ada = await createAccount(fx);
    const oldHash = await passwordHashOf(ada.id);
    await fx.accounts.changePassword(accountActor(ada.id), ada.id, NEW_PASSWORD);
    const newHash = await passwordHashOf(ada.id);
    expect(newHash).toMatch(/^\$argon2id\$/);
    expect(await fx.hasher.verify(newHash, NEW_PASSWORD)).toBe(true);
    const changes = await globalChanges('platform.account', ada.id);
    // One statement set the hash and moved the session counter, so the log holds one entry for both.
    expect(changes.map((c) => [c.action, c.actor, c.secret_columns_changed])).toEqual([
      ['insert', 'system:test', ['password_hash']],
      ['update', `account:${ada.id}`, ['password_hash']],
    ]);
    expect(changes[1]?.old_row?.['session_epoch']).toBe(0);
    expect(changes[1]?.new_row?.['session_epoch']).toBe(1);
    const secrets = [ada.password, NEW_PASSWORD, ...hashParts(oldHash), ...hashParts(newHash)];
    for (const change of changes) {
      expect(loggedColumns(change)).not.toContain('password_hash');
      for (const secret of secrets) {
        expect(change.stored).not.toContain(secret);
      }
    }
    const logged = fx.app.logger.allText();
    for (const secret of secrets) {
      expect(logged).not.toContain(secret);
    }
  });

  it('records a change to the multi-factor secret only as changed', async () => {
    const ada = await createAccount(fx, { password: null });
    await fx.superuserDb.run(
      (trx) =>
        trx
          .updateTable('platform.account')
          .set({ mfa_secret_enc: MFA_SECRET })
          .where('id', '=', ada.id)
          .execute(),
      { actor: TEST_ACTOR },
    );
    await setAccountStatus(fx, ada, 'disabled');
    const changes = await globalChanges('platform.account', ada.id);
    // A secret counts as changed on insert only when it is set.
    expect(changes.map((c) => [c.action, c.secret_columns_changed])).toEqual([
      ['insert', []],
      ['update', ['mfa_secret_enc']],
      ['update', []],
    ]);
    for (const change of changes) {
      expect(loggedColumns(change)).not.toContain('mfa_secret_enc');
      expect(loggedColumns(change)).not.toContain('password_hash');
      expect(change.stored).not.toContain(MFA_SECRET);
    }
  });

  it('rejects a global change with no actor', async () => {
    const school = await seedInstitution(fx.systemDb, { name: 'Unchanged School' });
    const ada = await createAccount(fx);
    await expect(
      fx.systemDb.run((trx) =>
        trx
          .updateTable('platform.institution')
          .set({ name: 'x' })
          .where('id', '=', school.id)
          .execute(),
      ),
    ).rejects.toThrow(/audit actor missing/);
    await expect(
      fx.systemDb.run((trx) =>
        trx.insertInto('platform.institution').values(buildInstitution()).execute(),
      ),
    ).rejects.toThrow(/audit actor missing/);
    await expect(
      fx.systemDb.run((trx) =>
        trx
          .updateTable('platform.account')
          .set({ status: 'disabled' })
          .where('id', '=', ada.id)
          .execute(),
      ),
    ).rejects.toThrow(/audit actor missing/);
    // Nothing was written.
    expect((await globalChanges('platform.institution', school.id)).map((c) => c.action)).toEqual([
      'insert',
    ]);
    expect((await globalChanges('platform.account', ada.id)).map((c) => c.action)).toEqual([
      'insert',
    ]);
    const stored = await fx.systemDb.run((trx) =>
      trx.selectFrom('platform.institution').select('name').where('id', '=', school.id).execute(),
    );
    expect(stored).toEqual([{ name: 'Unchanged School' }]);
  });

  it.each([
    ['blank', ' ', /audit actor missing/],
    ['only a tab and a line break', '\t\n', /audit actor missing/],
    ['written with a non-breaking space', `system:test${NO_BREAK_SPACE}`, /audit actor invalid/],
    ['written with a zero-width space', `system:te${ZERO_WIDTH_SPACE}st`, /audit actor invalid/],
    ['written with a Cyrillic letter', `account:${CYRILLIC_SMALL_A}da`, /audit actor invalid/],
    ['written with an inner space', 'system:nightly import', /audit actor invalid/],
  ])('refuses a global change whose actor is %s', async (_case, actor, error) => {
    await expect(
      rawAppQuery(
        // eslint-disable-next-line no-restricted-syntax -- a caller outside SystemDb sets an actor no helper would build
        `do $$ begin
           perform set_config('app.actor', '${actor}', true);
           update platform.institution set name = name where id = '${fx.cci.id}';
         end $$`,
      ),
    ).rejects.toThrow(error);
  });

  it('refuses to change the id of a global row, which would split its history', async () => {
    const school = await seedInstitution(fx.systemDb);
    await expect(
      fx.systemDb.run(
        (trx) =>
          trx
            .updateTable('platform.institution')
            .set({ id: randomUUID() })
            .where('id', '=', school.id)
            .execute(),
        { actor: TEST_ACTOR },
      ),
    ).rejects.toThrow(/audit row id change refused/);
  });

  it.each([
    ['select', 'select count(*) from audit.global_change_log'],
    [
      'insert',
      `insert into audit.global_change_log (table_name, row_id, action, actor)
       values ('platform.account', gen_random_uuid(), 'insert', 'forged')`,
    ],
    ['update', `update audit.global_change_log set actor = 'forged'`],
    ['delete', 'delete from audit.global_change_log'],
    ['truncate', 'truncate audit.global_change_log'],
  ])('hides the global log from the app role: %s is refused', async (_op, statement) => {
    await expect(rawAppQuery(statement)).rejects.toThrow(
      /permission denied for table global_change_log/,
    );
  });

  it('hides the global log from SystemDb, which runs as the app role', async () => {
    await expect(
      fx.systemDb.run((trx) => trx.selectFrom('audit.global_change_log').select('actor').execute()),
    ).rejects.toThrow(/permission denied for table global_change_log/);
  });

  it('writes no audit row for sessions or sign-in counters', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await expectRefused(fx, CCI_HOST, ada.email, WRONG_PASSWORD);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    // The writes happened: a session started and was revoked, and a counter row was written and cleared.
    const written = await query(
      fx.testDb.adminUrl,
      `select (select count(*)::int from platform.session where account_id = $1 and revoked_at is not null) as sessions,
         (select count(*)::int from platform.sign_in_throttle where email_hash = $2) as counters`,
      [ada.id, sha256(normaliseEmail(ada.email))],
    );
    expect(written.rows).toEqual([{ sessions: 1, counters: 1 }]);
    for (const log of [TENANT_LOG, GLOBAL_LOG] as const) {
      expect(await countLogged(fx.testDb.adminUrl, log, UNTRACKED_TABLES)).toEqual([0, 0]);
    }
  });
});
