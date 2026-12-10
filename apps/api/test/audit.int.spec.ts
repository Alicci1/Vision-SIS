import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../src/platform/audit/audit.service';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Database } from '../src/platform/db/types';
import { failOnPoolError, query, startTestDb, type TestDb } from './helpers/db';
import {
  buildCampus,
  createCampus,
  ctxFor,
  renameCampus,
  seedInstitution,
  type TestInstitution,
} from './helpers/tenancy';

describe('audit', () => {
  let testDb: TestDb;
  let database: Database;
  let tenantDb: TenantDb;
  let audit: AuditService;
  let a: TestInstitution;
  let b: TestInstitution;

  /** Runs SQL as visionsis_app on a fresh connection, outside TenantDb. */
  async function rawAppQuery(text: string): Promise<Record<string, unknown>[]> {
    return (await query(testDb.url, text)).rows;
  }

  /**
   * Runs one statement as the superuser, whom row security does not stop, with the actor set and the
   * institution setting given. Callers interpolate only database-made UUIDs, so building the SQL is safe.
   */
  async function writeAsSuperuser(institutionSetting: string, statement: string): Promise<void> {
    await query(
      testDb.adminUrl,
      // eslint-disable-next-line no-restricted-syntax -- the superuser sets the settings itself, as no TenantDb can
      `do $$ begin
         perform set_config('app.actor', 'system:test', true);
         perform set_config('app.institution_id', '${institutionSetting}', true);
         ${statement};
       end $$`,
    );
  }

  beforeAll(async () => {
    testDb = await startTestDb();
    database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    tenantDb = new TenantDb(database);
    const systemDb = new SystemDb(database);
    a = await seedInstitution(systemDb);
    b = await seedInstitution(systemDb);
    audit = new AuditService(tenantDb);
  });

  afterAll(async () => {
    try {
      await database.destroy();
    } finally {
      await testDb.stop();
    }
  });

  it('records who changed what', async () => {
    const id = await createCampus(tenantDb, ctxFor(a, 'account:u1'), 'Main');
    await renameCampus(tenantDb, ctxFor(a, 'account:u2'), id, 'Anaheim');
    const h = await audit.history(ctxFor(a), 'platform.campus', id);
    expect(h.map((e) => [e.action, e.actor])).toEqual([
      ['insert', 'account:u1'],
      ['update', 'account:u2'],
    ]);
    expect(h[0]).toMatchObject({ table_name: 'platform.campus', row_id: id, old_row: null });
    expect(h[0]?.new_row?.['name']).toBe('Main');
    expect(h[1]?.old_row?.['name']).toBe('Main');
    expect(h[1]?.new_row?.['name']).toBe('Anaheim');
  });

  it('keeps several changes in one transaction in order, archiving as an update', async () => {
    const id = await tenantDb.run(ctxFor(a, 'account:u3'), async (trx) => {
      const row = await trx
        .insertInto('platform.campus')
        .values(buildCampus({ institution_id: a.id, name: 'First' }))
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const name of ['Second', 'Third']) {
        await trx.updateTable('platform.campus').set({ name }).where('id', '=', row.id).execute();
      }
      await trx
        .updateTable('platform.campus')
        .set({ archived_at: new Date() })
        .where('id', '=', row.id)
        .execute();
      return row.id;
    });
    const h = await audit.history(ctxFor(a), 'platform.campus', id);
    expect(
      h.map((e) => [e.action, e.new_row?.['name'], e.new_row?.['archived_at'] !== null]),
    ).toEqual([
      ['insert', 'First', false],
      ['update', 'Second', false],
      ['update', 'Third', false],
      ['update', 'Third', true],
    ]);
  });

  it('refuses a history request for a row id that is not a UUID', async () => {
    await expect(audit.history(ctxFor(a), 'platform.campus', 'not-a-uuid')).rejects.toThrow(
      'Invalid row id: expected a UUID',
    );
  });

  it.each(['', ' ', '\t\n'])('rejects a change whose actor is %j', async (actor) => {
    await expect(createCampus(tenantDb, { ...ctxFor(a), actor }, 'x')).rejects.toThrow(
      /audit actor missing/,
    );
  });

  it.each([
    ['no institution is set', (): string => '', /audit institution missing/],
    ['another institution is set', (): string => b.id, /audit institution mismatch/],
  ])(
    'refuses to record a change when %s, even for a role that row security does not stop',
    async (_case, setting, error) => {
      const insert = `insert into platform.campus (institution_id, name, time_zone)
                      values ('${a.id}', 'x', 'UTC')`;
      await expect(writeAsSuperuser(setting(), insert)).rejects.toThrow(error);
    },
  );

  it('refuses to record a change after the statement moved the setting to another institution', async () => {
    await expect(
      tenantDb.run(ctxFor(a), (trx) =>
        // eslint-disable-next-line no-restricted-syntax -- a hostile statement moves the setting after row security passed
        sql`insert into platform.campus (institution_id, name, time_zone) values (${a.id}, 'x', 'UTC')
            returning set_config('app.institution_id', ${b.id}, true)`.execute(trx),
      ),
    ).rejects.toThrow(/audit institution mismatch/);
  });

  it('refuses to change the id of a row, which would split its history', async () => {
    const id = await createCampus(tenantDb, ctxFor(a), 'Fixed id');
    await expect(
      tenantDb.run(ctxFor(a), (trx) =>
        trx.updateTable('platform.campus').set({ id: randomUUID() }).where('id', '=', id).execute(),
      ),
    ).rejects.toThrow(/audit row id change refused/);
  });

  it('refuses to move a row to another institution, even for a role that row security does not stop', async () => {
    const id = await createCampus(tenantDb, ctxFor(a), 'Stays');
    const move = `update platform.campus set institution_id = '${b.id}' where id = '${id}'`;
    await expect(writeAsSuperuser(b.id, move)).rejects.toThrow(/audit institution change refused/);
  });

  it('records the table name unquoted, as the generated types name it', async () => {
    await query(
      testDb.adminUrl,
      `do $$ begin
         set local role visionsis_migrator;
         create table platform."order" (
           id uuid primary key default gen_random_uuid(),
           institution_id uuid not null references platform.institution (id)
         );
         perform platform.enable_tenant_table('platform."order"');
       end $$`,
    );
    await writeAsSuperuser(
      a.id,
      `insert into platform."order" (institution_id) values ('${a.id}')`,
    );
    const { rows } = await query(
      testDb.adminUrl,
      `select distinct table_name from audit.change_log where table_name like '%order%'`,
    );
    expect(rows).toEqual([{ table_name: 'platform.order' }]);
  });

  it('keeps audit.capture() a definer function that no other role can attach', async () => {
    const { rows } = await query(
      testDb.adminUrl,
      `select p.prosecdef as "securityDefiner",
         pg_get_userbyid(p.proowner)::text as owner,
         p.proconfig as config,
         array(
           select case when acl.grantee = 0 then 'public' else pg_get_userbyid(acl.grantee)::text end
           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
           where acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner
         ) as "executeGrantedTo"
       from pg_proc p where p.oid = 'audit.capture()'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        securityDefiner: true,
        owner: 'visionsis_migrator',
        config: ['search_path=pg_catalog, pg_temp'],
        executeGrantedTo: [],
      },
    ]);
  });

  it("does not show one institution another institution's history", async () => {
    await createCampus(tenantDb, ctxFor(b), 'Theirs');
    const id = await createCampus(tenantDb, ctxFor(a), 'Ours');
    expect(await audit.history(ctxFor(a), 'platform.campus', id)).toHaveLength(1);
    expect(await audit.history(ctxFor(b), 'platform.campus', id)).toEqual([]);
    // Row security, not only the service's own filter, hides the other institution's entries.
    const seenByB = await tenantDb.run(ctxFor(b), (trx) =>
      trx.selectFrom('audit.change_log').select('institution_id').distinct().execute(),
    );
    expect(seenByB.map((r) => r.institution_id)).toEqual([b.id]);
    expect(await rawAppQuery('select count(*)::int as n from audit.change_log')).toEqual([
      { n: 0 },
    ]);
  });

  it.each([
    [
      'insert',
      `insert into audit.change_log (institution_id, table_name, row_id, action, actor)
       values (gen_random_uuid(), 'platform.campus', gen_random_uuid(), 'insert', 'forged')`,
    ],
    ['update', `update audit.change_log set actor = 'forged'`],
    ['delete', 'delete from audit.change_log'],
    ['truncate', 'truncate audit.change_log'],
  ])('refuses %s on audit.change_log to the app role', async (_op, statement) => {
    await expect(rawAppQuery(statement)).rejects.toThrow(/permission denied for table change_log/);
  });

  it('does not let the app role switch the audit trigger off or attach it to a table of its own', async () => {
    await expect(
      rawAppQuery('alter table platform.campus disable trigger audit_capture'),
    ).rejects.toThrow(/must be owner/);
    await expect(rawAppQuery('set session_replication_role = replica')).rejects.toThrow(
      /permission denied to set parameter/,
    );
    await expect(
      rawAppQuery(
        `do $$ begin
           create temp table forged (id uuid primary key, institution_id uuid not null);
           create trigger audit_capture after insert on forged
             for each row execute function audit.capture();
         end $$`,
      ),
    ).rejects.toThrow(/permission denied for function audit\.capture/);
  });

  it('records each change once after enable_tenant_table runs again', async () => {
    // As the owner, the way a later migration re-runs it.
    await query(
      testDb.adminUrl,
      `do $$ begin
         set local role visionsis_migrator;
         perform platform.enable_tenant_table('platform.campus');
       end $$`,
    );
    const id = await createCampus(tenantDb, ctxFor(a), 'Once');
    await renameCampus(tenantDb, ctxFor(a), id, 'Still once');
    const h = await audit.history(ctxFor(a), 'platform.campus', id);
    expect(h.map((e) => e.action)).toEqual(['insert', 'update']);
  });

  it.each([
    ['has no id', 'institution_id uuid not null'],
    ['has an id that is not a uuid', 'id int primary key, institution_id uuid not null'],
    [
      'has an id uuid that is not the primary key',
      'id uuid not null, institution_id uuid not null',
    ],
  ])('enable_tenant_table refuses a table that %s', async (_case, columns) => {
    await expect(
      query(
        testDb.adminUrl,
        `do $$ begin
           create temp table candidate (${columns});
           perform platform.enable_tenant_table('candidate');
         end $$`,
      ),
    ).rejects.toThrow(/primary key id uuid/);
  });
});
