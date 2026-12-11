// pnpm api operator:create-institution. It connects as the table owner (DATABASE_URL_MIGRATOR, as migrations do), so the
// app role needs no global write grants, and records every write as system:create-institution. In one transaction it
// creates the school, its starter roles, the administrator's account (or reuses it), membership and Institution
// administrator assignment, and a one-time password setup token; after the commit it makes the school's data key, and
// prints the setup link. Before it writes anything it proves its master key on a data key already made, if there is
// one. The runs here call the command line in this process, against the test database, on the test clock; one runs the
// real pnpm script. A reused administrator account: operator-accounts.int.spec.ts.
import { exec } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openOwnerConnection } from '../src/cli/owner-connection';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { parseInstitutionId } from '../src/platform/ids';
import { bodyOf } from './helpers/app';
import { sha256, startAuthFixture, type AuthFixture } from './helpers/auth';
import { failOnPoolError, query } from './helpers/db';
import { randomMasterKey, randomMasterKeyText } from './helpers/master-key';
import { HOUR_MS, postPasswordSetup } from './helpers/operator';
import {
  createInstitutionArgs,
  createSchool,
  ownerConfig,
  setupLinksOf,
  setupTokenOf,
} from './helpers/operator-cli';

const run = promisify(exec);
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// The API's master key, known here so the real script can be given the same one.
const MASTER_KEY_TEXT = randomMasterKeyText();
const ACTOR = 'system:create-institution';
const PASSWORD = 'an invented first passphrase';
const INVALID = {
  error: 'password_setup_invalid',
  message: 'This password setup link is not valid. Ask for a new one.',
};
const STARTER_ROLES = [
  { name: 'Business office', requires_mfa: true },
  { name: 'Institution administrator', requires_mfa: true },
  { name: 'Instructor', requires_mfa: true },
  { name: 'Program director', requires_mfa: true },
  { name: 'Registrar', requires_mfa: true },
  { name: 'Student', requires_mfa: false },
];
const idRowSchema = z.object({ id: z.uuid() });
const newAdminSchema = z.strictObject({
  id: z.uuid(),
  noPassword: z.literal(true),
  isOperator: z.literal(false),
});

describe('operator:create-institution', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: { VISIONSIS_MASTER_KEY: MASTER_KEY_TEXT } });
  });

  afterAll(async () => {
    await fx.close();
  });

  async function rows(text: string, params: readonly unknown[] = []): Promise<unknown[]> {
    return (await query(fx.testDb.adminUrl, text, params)).rows;
  }

  async function idOf(text: string, params: readonly unknown[]): Promise<string | null> {
    const [row] = await rows(text, params);
    return row === undefined ? null : idRowSchema.parse(row).id;
  }

  it('creates the school, its roles, its administrator and a setup token, all as system:create-institution', async () => {
    const result = await createSchool(fx, {
      slug: 'maple',
      name: 'Maple Institute',
      timeZone: 'America/New_York',
      adminEmail: '  Maple.Head@Example.test ',
    });
    expect([result.exitCode, result.err]).toEqual([0, []]);
    const token = setupTokenOf(result, 'maple.test.local');
    // The link is the only line that holds the token, and nothing printed holds its hash.
    expect(result.out.filter((line) => line.includes(token))).toHaveLength(1);
    expect(result.out.join('\n')).not.toContain(sha256(token).toString('hex'));
    const institutionId = parseInstitutionId(
      await idOf("select id from platform.institution where slug = 'maple'", []),
    );
    expect(
      await rows(
        'select name, time_zone, locale, currency, status from platform.institution where id = $1',
        [institutionId],
      ),
    ).toEqual([
      {
        name: 'Maple Institute',
        time_zone: 'America/New_York',
        locale: 'en-US',
        currency: 'USD',
        status: 'active',
      },
    ]);
    const accounts = await rows(
      `select id, password_hash is null as "noPassword", is_operator as "isOperator"
       from platform.account where email = 'maple.head@example.test'`,
    );
    expect(accounts).toHaveLength(1);
    // A new account: no password until the link is used, and not an operator.
    const accountId = newAdminSchema.parse(accounts[0]).id;
    expect(
      await rows(
        'select name, requires_mfa from platform.role where institution_id = $1 order by name',
        [institutionId],
      ),
    ).toEqual(STARTER_ROLES);
    expect(
      await rows(
        `select r.name, ra.scope_type from platform.role_assignment ra
         join platform.role r on r.id = ra.role_id
         join platform.membership m on m.id = ra.membership_id
         where m.institution_id = $1 and m.account_id = $2 and m.status = 'active'`,
        [institutionId, accountId],
      ),
    ).toEqual([{ name: 'Institution administrator', scope_type: 'institution' }]);
    const now = fx.clock.now();
    expect(
      await rows(
        'select token_hash, created_at, expires_at, used_at from platform.password_setup where account_id = $1',
        [accountId],
      ),
    ).toEqual([
      {
        token_hash: sha256(token),
        created_at: now,
        expires_at: new Date(now.getTime() + 24 * HOUR_MS),
        used_at: null,
      },
    ]);
    // The key was made after the commit, under the API's own master key: the API can read it.
    await expect(fx.app.get(Crypto).forReading(institutionId)).resolves.toBeDefined();
    expect(
      await rows(
        `select distinct table_name, actor from audit.change_log where institution_id = $1
         order by table_name`,
        [institutionId],
      ),
    ).toEqual([
      { table_name: 'platform.institution_key', actor: 'system:crypto' },
      { table_name: 'platform.membership', actor: ACTOR },
      { table_name: 'platform.role', actor: ACTOR },
      { table_name: 'platform.role_assignment', actor: ACTOR },
      { table_name: 'platform.role_permission', actor: ACTOR },
    ]);
    expect(
      await rows(
        `select table_name, action, actor from audit.global_change_log
         where row_id = $1 or row_id = $2 or row_id in (select id from platform.password_setup where account_id = $2)
         order by seq`,
        [institutionId, accountId],
      ),
    ).toEqual(
      ['platform.institution', 'platform.account', 'platform.password_setup'].map((table) => ({
        table_name: table,
        action: 'insert',
        actor: ACTOR,
      })),
    );
  });

  it('refuses a slug that is taken, and creates nothing', async () => {
    expect(
      (await createSchool(fx, { slug: 'spruce', adminEmail: 'one@spruce.test' })).exitCode,
    ).toBe(0);
    const again = await createSchool(fx, { slug: 'spruce', adminEmail: 'two@spruce.test' });
    expect(again.exitCode).toBe(1);
    expect(again.err.join('\n')).toMatch(/spruce/);
    expect(setupLinksOf(again, 'spruce.test.local')).toEqual([]);
    expect(
      await idOf("select id from platform.account where email = 'two@spruce.test'", []),
    ).toBeNull();
  });

  it('creates nothing at all when a step inside the transaction fails', async () => {
    await query(
      fx.testDb.adminUrl,
      `create function public.fail_assignment() returns trigger language plpgsql
       as $$ begin raise exception 'invented assignment failure'; end $$`,
    );
    await query(
      fx.testDb.adminUrl,
      `create trigger fail_assignment before insert on platform.role_assignment
       for each row execute function public.fail_assignment()`,
    );
    try {
      const result = await createSchool(fx, { slug: 'willow', adminEmail: 'head@willow.test' });
      expect(result.exitCode).toBe(1);
      expect(result.err.join('\n')).toMatch(/invented assignment failure/);
      expect(result.out).toEqual([]);
    } finally {
      await query(fx.testDb.adminUrl, 'drop trigger fail_assignment on platform.role_assignment');
      await query(fx.testDb.adminUrl, 'drop function public.fail_assignment()');
    }
    expect(await idOf("select id from platform.institution where slug = 'willow'", [])).toBeNull();
    expect(
      await idOf("select id from platform.account where email = 'head@willow.test'", []),
    ).toBeNull();
  });

  it('refuses a master key that does not open the data keys already made, and writes nothing', async () => {
    // A data key made under the API's master key.
    await fx.app.get(Crypto).forWriting(fx.cci.id);
    const count = 'select count(*)::int as n from audit.global_change_log';
    const before = await rows(count);
    const school = { slug: 'fir', adminEmail: 'head@fir.test' };
    const refused = await createSchool(fx, school, { masterKey: randomMasterKey() });
    expect(refused.exitCode).toBe(1);
    expect(refused.out).toEqual([]);
    expect(refused.err.join('\n')).toMatch(/master key.*Nothing was written/s);
    expect(await idOf("select id from platform.institution where slug = 'fir'", [])).toBeNull();
    expect(
      await idOf("select id from platform.account where email = 'head@fir.test'", []),
    ).toBeNull();
    expect(await rows(count)).toEqual(before);
    // With the master key the data keys were made under, the same school is created.
    const created = await createSchool(fx, school);
    expect([created.exitCode, created.err]).toEqual([0, []]);
    const institutionId = parseInstitutionId(
      await idOf("select id from platform.institution where slug = 'fir'", []),
    );
    await expect(fx.app.get(Crypto).forReading(institutionId)).resolves.toBeDefined();
  });

  it('prints the link and exits 3 when the key cannot be made after the commit', async () => {
    const result = await createSchool(
      fx,
      { slug: 'aspen', adminEmail: 'head@aspen.test' },
      {
        keys: (opened) => ({
          forReading: (institutionId) => opened.forReading(institutionId),
          forWriting: () => Promise.reject(new Error('invented key failure')),
        }),
      },
    );
    expect(result.exitCode).toBe(3);
    expect(result.err.join('\n')).toMatch(/key/i);
    const institutionId = await idOf(
      "select id from platform.institution where slug = 'aspen'",
      [],
    );
    expect(
      await rows('select id from platform.institution_key where institution_id = $1', [
        institutionId,
      ]),
    ).toEqual([]);
    // The school is usable without its key: the first encryption makes it.
    await postPasswordSetup(fx.api, 'aspen.test.local', {
      token: setupTokenOf(result, 'aspen.test.local'),
      password: PASSWORD,
    }).expect(204);
  });

  it('gives a link whose token works once and only once', async () => {
    const result = await createSchool(fx, { slug: 'larch', adminEmail: 'head@larch.test' });
    const body = { token: setupTokenOf(result, 'larch.test.local'), password: PASSWORD };
    await postPasswordSetup(fx.api, 'larch.test.local', body).expect(204);
    const again = await postPasswordSetup(fx.api, 'larch.test.local', body).expect(400);
    expect(bodyOf(again)).toEqual(INVALID);
  });

  it('connects as the table owner, not as the superuser in its URL', async () => {
    const connection = openOwnerConnection(ownerConfig(fx), fx.clock, failOnPoolError);
    try {
      const result = await connection.systemDb.run((trx) =>
        sql<{ user: string }>`select current_user as "user"`.execute(trx),
      );
      expect(result.rows).toEqual([{ user: 'visionsis_migrator' }]);
    } finally {
      await connection.close();
    }
  });

  it('runs through the real pnpm api script', async () => {
    const args = createInstitutionArgs({
      slug: 'hazel',
      name: 'Hazel',
      adminEmail: 'head@hazel.test',
    });
    const { stdout } = await run(`pnpm --silent api ${args.join(' ')}`, {
      cwd: ROOT_DIR,
      env: {
        // eslint-disable-next-line no-restricted-properties -- the child needs this process's PATH to find pnpm and node
        ...process.env,
        DATABASE_URL_MIGRATOR: fx.testDb.adminUrl,
        BASE_DOMAIN: 'test.local',
        // The API's own key: the command proves it on the data keys the runs before this one made.
        VISIONSIS_MASTER_KEY: MASTER_KEY_TEXT,
      },
    });
    expect(stdout).toMatch(/^https:\/\/hazel\.test\.local\/set-password#token=[A-Za-z0-9_-]{43}$/m);
    const institutionId = parseInstitutionId(
      await idOf("select id from platform.institution where slug = 'hazel'", []),
    );
    await expect(fx.app.get(Crypto).forReading(institutionId)).resolves.toBeDefined();
  });
});
