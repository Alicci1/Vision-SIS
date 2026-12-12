// The app_api schema: the database functions the app role may call, and the app's only way to end an account's
// sessions or change its password. The app role cannot write the session counter or the password hash itself (Ali's
// decision: the app role must not update the session counter directly), so it can move the counter only by one at a
// time, never to the bigint maximum where ending sessions would fail. Each function runs as its owner, the migrator,
// and makes one update, which the global audit trigger records under the caller's actor like any other change.
// Ending sessions through AccountService: auth-end-sessions.int.spec.ts.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accountActor, systemActor, type Actor } from '../src/platform/actor';
import type { AccountStatus } from '../src/platform/auth/account.service';
import { parseAccountId, type AccountId } from '../src/platform/ids';
import { GLOBAL_LOG, loggedChanges } from './helpers/audit-log';
import { createAccount, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import { TEST_ACTOR } from './helpers/tenancy';

const NEW_PASSWORD = 'a new passphrase';
const BIGINT_MAX = '9223372036854775807';
const CONCURRENT_CALLS = 3;
const POLL_INTERVAL_MS = 20;
const POLL_ATTEMPTS = 250;
const FIXED_SEARCH_PATH = 'search_path=pg_catalog, pg_temp';

const accountStateSchema = z.object({
  epoch: z.number(),
  status: z.string(),
  passwordHash: z.string().nullable(),
});
type AccountState = z.infer<typeof accountStateSchema>;
const countSchema = z.object({ n: z.number() });
const functionsSchema = z.array(
  z.object({
    function: z.string(),
    securityDefiner: z.boolean(),
    owner: z.string(),
    config: z.array(z.string()).nullable(),
    executeGrantedTo: z.array(z.string()),
  }),
);
const schemaAccessSchema = z.object({
  owner: z.string(),
  grants: z.array(z.string()),
  publicUsage: z.boolean(),
});

/** A statement for one account, given a valid password hash for the statements that set one. */
type AccountStatement = (id: AccountId, passwordHash: string) => RawBuilder<unknown>;

function endSessions(id: AccountId): RawBuilder<unknown> {
  return sql`select app_api.end_account_sessions(${id})`;
}

function changePassword(id: AccountId, passwordHash: string): RawBuilder<unknown> {
  return sql`select app_api.change_account_password(${id}, ${passwordHash})`;
}

function setStatus(id: AccountId, status: AccountStatus): RawBuilder<unknown> {
  return sql`select app_api.set_account_status(${id}, ${status})`;
}

const ACCOUNT_FUNCTIONS: [string, AccountStatement][] = [
  ['end_account_sessions', endSessions],
  ['change_account_password', changePassword],
  ['set_account_status', (id) => setStatus(id, 'disabled')],
];

const DIRECT_WRITES: [string, AccountStatement][] = [
  [
    'adds one to the session counter',
    (id) => sql`update platform.account set session_epoch = session_epoch + 1 where id = ${id}`,
  ],
  [
    'sets the session counter to the bigint maximum',
    (id) => sql`update platform.account set session_epoch = ${BIGINT_MAX} where id = ${id}`,
  ],
  [
    'sets the password hash',
    (id, passwordHash) =>
      sql`update platform.account set password_hash = ${passwordHash} where id = ${id}`,
  ],
];

describe('app_api', () => {
  let fx: AuthFixture;
  let newHash: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    newHash = await fx.hasher.hash(NEW_PASSWORD);
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Runs the statement as the app role through SystemDb, recorded under the actor given, or with no actor. */
  async function asApp(statement: RawBuilder<unknown>, actor?: Actor): Promise<void> {
    await fx.systemDb.run(
      async (trx) => {
        await statement.execute(trx);
      },
      actor === undefined ? undefined : { actor },
    );
  }

  async function accountState(id: AccountId): Promise<AccountState> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select session_epoch::int as epoch, status, password_hash as "passwordHash"
       from platform.account where id = $1`,
      [id],
    );
    return accountStateSchema.parse(rows[0]);
  }

  async function loggedActions(id: AccountId): Promise<string[]> {
    const changes = await loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, 'platform.account', id);
    return changes.map((c) => c.action);
  }

  /** How many connections are waiting for a lock inside end_account_sessions. */
  async function callsWaitingForLock(): Promise<number> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select count(*)::int as n from pg_stat_activity
       where wait_event_type = 'Lock' and query like '%app_api.end_account_sessions%'`,
    );
    return countSchema.parse(rows[0]).n;
  }

  async function waitForCallsWaiting(count: number): Promise<void> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      if ((await callsWaitingForLock()) === count) {
        return;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    throw new Error(`Expected ${String(count)} calls waiting for the account's row lock`);
  }

  it.each(DIRECT_WRITES)('refuses the app role a direct update that %s', async (_name, write) => {
    const ada = await createAccount(fx);
    const before = await accountState(ada.id);
    await expect(asApp(write(ada.id, newHash), TEST_ACTOR)).rejects.toThrow(
      /permission denied for table account/,
    );
    expect(await accountState(ada.id)).toEqual(before);
  });

  it('moves the counter by one when sessions end, the password changes or the account is disabled', async () => {
    const ada = await createAccount(fx);
    const states = [await accountState(ada.id)];
    for (const statement of [
      endSessions(ada.id),
      changePassword(ada.id, newHash),
      setStatus(ada.id, 'disabled'),
      // Enabling ends nothing.
      setStatus(ada.id, 'active'),
    ]) {
      await asApp(statement, TEST_ACTOR);
      states.push(await accountState(ada.id));
    }
    expect(states.map((s) => [s.epoch, s.status, s.passwordHash === newHash])).toEqual([
      [0, 'active', false],
      [1, 'active', false],
      [2, 'active', true],
      [3, 'disabled', true],
      [3, 'active', true],
    ]);
  });

  it('adds exactly one per call when calls to end sessions run at the same time', async () => {
    const ada = await createAccount(fx);
    // Returned inside an object: the transaction must end, releasing the row, before the calls can finish.
    const { calls } = await fx.superuserDb.run(async (trx) => {
      // Holding the row makes every call wait, so that all of them then update it against each other.
      await sql`select from platform.account where id = ${ada.id} for update`.execute(trx);
      const started = Promise.allSettled(
        Array.from({ length: CONCURRENT_CALLS }, () => asApp(endSessions(ada.id), TEST_ACTOR)),
      );
      await waitForCallsWaiting(CONCURRENT_CALLS);
      return { calls: started };
    });
    expect(await calls).toEqual(
      Array.from({ length: CONCURRENT_CALLS }, () => ({ status: 'fulfilled', value: undefined })),
    );
    expect((await accountState(ada.id)).epoch).toBe(CONCURRENT_CALLS);
  });

  it("records each call as one global-log entry under the caller's actor", async () => {
    const operator = await createAccount(fx);
    const ada = await createAccount(fx);
    const operatorActor = accountActor(operator.id);
    const adaActor = accountActor(ada.id);
    const nightly = systemActor('nightly');
    await asApp(endSessions(ada.id), adaActor);
    await asApp(changePassword(ada.id, newHash), adaActor);
    await asApp(setStatus(ada.id, 'disabled'), operatorActor);
    await asApp(setStatus(ada.id, 'active'), nightly);
    const changes = await loggedChanges(fx.testDb.adminUrl, GLOBAL_LOG, 'platform.account', ada.id);
    expect(
      changes.map((c) => [
        c.action,
        c.actor,
        c.old_row?.['session_epoch'],
        c.new_row?.['session_epoch'],
        c.new_row?.['status'],
        c.secret_columns_changed,
      ]),
    ).toEqual([
      ['insert', TEST_ACTOR, undefined, 0, 'active', ['password_hash']],
      ['update', adaActor, 0, 1, 'active', []],
      ['update', adaActor, 1, 2, 'active', ['password_hash']],
      ['update', operatorActor, 2, 3, 'disabled', []],
      ['update', nightly, 3, 3, 'active', []],
    ]);
  });

  it.each(ACCOUNT_FUNCTIONS)(
    'refuses %s with no actor, and changes nothing',
    async (_name, call) => {
      const ada = await createAccount(fx);
      const before = await accountState(ada.id);
      await expect(asApp(call(ada.id, newHash))).rejects.toThrow(/audit actor missing/);
      expect(await accountState(ada.id)).toEqual(before);
      expect(await loggedActions(ada.id)).toEqual(['insert']);
    },
  );

  it.each(ACCOUNT_FUNCTIONS)(
    '%s raises an error for an account that does not exist',
    async (_name, call) => {
      await expect(asApp(call(parseAccountId(randomUUID()), newHash), TEST_ACTOR)).rejects.toThrow(
        /^account not found$/,
      );
    },
  );

  it('holds exactly the pinned functions, each run as the migrator and callable by the app role alone', async () => {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select p.oid::regprocedure::text as function,
         p.prosecdef as "securityDefiner",
         pg_get_userbyid(p.proowner)::text as owner,
         p.proconfig::text[] as config,
         array(
           select case when acl.grantee = 0 then 'public' else pg_get_userbyid(acl.grantee)::text end
           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
           where acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner
           order by 1
         ) as "executeGrantedTo"
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'app_api'
       order by 1`,
    );
    const pinned = (signature: string): z.infer<typeof functionsSchema>[number] => ({
      function: signature,
      securityDefiner: true,
      owner: 'visionsis_migrator',
      config: [FIXED_SEARCH_PATH],
      executeGrantedTo: ['visionsis_app'],
    });
    expect(functionsSchema.parse(rows)).toEqual([
      pinned('app_api.change_account_password(uuid,text)'),
      pinned('app_api.delete_stale_sign_in_throttle()'),
      pinned('app_api.end_account_sessions(uuid)'),
      pinned('app_api.set_account_status(uuid,text)'),
    ]);
  });

  it('is owned by the migrator, and only the app role may use it', async () => {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select pg_get_userbyid(n.nspowner)::text as owner,
         array(
           select (case when acl.grantee = 0 then 'public' else pg_get_userbyid(acl.grantee)::text end)
             || ' ' || acl.privilege_type
           from aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) acl
           where acl.grantee <> n.nspowner
           order by 1
         ) as grants,
         has_schema_privilege('public', n.oid, 'USAGE') as "publicUsage"
       from pg_namespace n
       where n.nspname = 'app_api'`,
    );
    expect(rows.map((row) => schemaAccessSchema.parse(row))).toEqual([
      { owner: 'visionsis_migrator', grants: ['visionsis_app USAGE'], publicUsage: false },
    ]);
  });
});
