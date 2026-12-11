// The audit machinery. enable_global_table and enable_tenant_table attach the audit triggers and declare a table's
// secret columns on them; the triggers leave a declared column's value out of the recorded rows and record only its
// name when the value changed (on insert: when it is set). A declared column that is renamed or dropped makes every
// change fail rather than be recorded, and a later run may add secret columns but never undeclare one. Both triggers
// check the actor in one shared function. No role but the migrator, their owner, may run these functions.
// Each test that needs a table makes a throwaway one, the way a migration does.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditService } from '../src/platform/audit/audit.service';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Database, Tx } from '../src/platform/db/types';
import {
  GLOBAL_LOG,
  loggedChanges,
  loggedColumns,
  TENANT_LOG,
  type AuditLog,
} from './helpers/audit-log';
import { asMigrator, failOnPoolError, query, startTestDb, type TestDb } from './helpers/db';
import {
  ctxFor,
  seedInstitution,
  setInstitutionStatus,
  TEST_ACTOR,
  type TestInstitution,
} from './helpers/tenancy';

// Invented stand-ins for encrypted secrets.
const FIRST_SECRET = 'invented-first-probe-secret';
const SECOND_SECRET = 'invented-second-probe-secret';
const TABLE_KINDS = ['tenant', 'global'] as const;
type TableKind = (typeof TABLE_KINDS)[number];
const LOG_OF: Record<TableKind, AuditLog> = { tenant: TENANT_LOG, global: GLOBAL_LOG };

const idRowSchema = z.object({ id: z.string() });
const functionGrantsSchema = z.array(
  z.object({ function: z.string(), executeGrantedTo: z.array(z.string()) }),
);

type ColumnValues = Record<string, string | null>;

describe('audit functions', () => {
  let testDb: TestDb;
  let database: Database;
  let tenantDb: TenantDb;
  let systemDb: SystemDb;
  let school: TestInstitution;

  beforeAll(async () => {
    testDb = await startTestDb();
    database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    tenantDb = new TenantDb(database);
    systemDb = new SystemDb(database);
    school = await seedInstitution(systemDb);
  });

  afterAll(async () => {
    try {
      await database.destroy();
    } finally {
      await testDb.stop();
    }
  });

  /**
   * Creates a table of the kind as the migrator, through that kind's enable function with api_secret declared secret,
   * and opens it to the app role as a real table would be.
   */
  async function createTable(kind: TableKind, table: string): Promise<void> {
    const owner =
      kind === 'tenant' ? 'institution_id uuid not null references platform.institution (id),' : '';
    await asMigrator(
      testDb.adminUrl,
      `create table ${table} (
         id uuid primary key default gen_random_uuid(), ${owner} label text not null, api_secret text
       );
       perform platform.enable_${kind}_table('${table}', '{api_secret}');
       grant select, insert, update on ${table} to visionsis_app`,
    );
  }

  /** Runs fn as the app role the way the kind of table is written: inside the school, or globally as system:test. */
  async function asWriter<T>(kind: TableKind, fn: (trx: Tx) => Promise<T>): Promise<T> {
    return kind === 'tenant'
      ? tenantDb.run(ctxFor(school), fn)
      : systemDb.run(fn, { actor: TEST_ACTOR });
  }

  async function insertRow(kind: TableKind, table: string, values: ColumnValues): Promise<string> {
    const row = kind === 'tenant' ? { institution_id: school.id, ...values } : values;
    const columns = sql.join(Object.keys(row).map((column) => sql.ref(column)));
    const result = await asWriter(kind, (trx) =>
      sql`insert into ${sql.table(table)} (${columns}) values (${sql.join(Object.values(row))})
          returning id`.execute(trx),
    );
    return idRowSchema.parse(result.rows[0]).id;
  }

  async function updateRow(
    kind: TableKind,
    table: string,
    id: string,
    values: ColumnValues,
  ): Promise<void> {
    const assignments = sql.join(
      Object.entries(values).map(([column, value]) => sql`${sql.ref(column)} = ${value}`),
    );
    await asWriter(kind, (trx) =>
      sql`update ${sql.table(table)} set ${assignments} where id = ${id}`.execute(trx),
    );
  }

  it.each(TABLE_KINDS)(
    'records a declared secret column of a %s table only by name, when it changes',
    async (kind) => {
      const table = `platform.${kind}_secret_probe`;
      await createTable(kind, table);
      const id = await insertRow(kind, table, { label: 'first', api_secret: FIRST_SECRET });
      await updateRow(kind, table, id, { label: 'second' });
      await updateRow(kind, table, id, { api_secret: SECOND_SECRET });
      await updateRow(kind, table, id, { label: 'third', api_secret: SECOND_SECRET });
      await updateRow(kind, table, id, { api_secret: null });
      const unset = await insertRow(kind, table, { label: 'unset', api_secret: null });
      const changes = await loggedChanges(testDb.adminUrl, LOG_OF[kind], table, id);
      expect(
        changes.map((c) => [c.action, c.new_row?.['label'], c.secret_columns_changed]),
      ).toEqual([
        ['insert', 'first', ['api_secret']],
        ['update', 'second', []],
        ['update', 'second', ['api_secret']],
        ['update', 'third', []],
        ['update', 'third', ['api_secret']],
      ]);
      const unsetChanges = await loggedChanges(testDb.adminUrl, LOG_OF[kind], table, unset);
      expect(unsetChanges.map((c) => c.secret_columns_changed)).toEqual([[]]);
      for (const change of [...changes, ...unsetChanges]) {
        expect(loggedColumns(change)).not.toContain('api_secret');
        expect(change.stored).not.toContain(FIRST_SECRET);
        expect(change.stored).not.toContain(SECOND_SECRET);
      }
    },
  );

  it.each(TABLE_KINDS)(
    'refuses to record a change to a %s table once a declared secret column is renamed',
    async (kind) => {
      const table = `platform.${kind}_renamed_probe`;
      await createTable(kind, table);
      await asMigrator(testDb.adminUrl, `alter table ${table} rename column api_secret to api_key`);
      await expect(insertRow(kind, table, { label: 'x', api_key: FIRST_SECRET })).rejects.toThrow(
        /audit secret column missing/,
      );
    },
  );

  it.each(TABLE_KINDS)(
    'refuses to undeclare a secret column of a %s table, and lets a later run declare another',
    async (kind) => {
      const table = `platform.${kind}_redeclared_probe`;
      await createTable(kind, table);
      await expect(
        asMigrator(testDb.adminUrl, `perform platform.enable_${kind}_table('${table}')`),
      ).rejects.toThrow(/already declares secret column api_secret, which cannot be undeclared/);
      await asMigrator(
        testDb.adminUrl,
        `alter table ${table} add column backup_secret text;
         perform platform.enable_${kind}_table('${table}', '{backup_secret,api_secret}')`,
      );
      const values = { label: 'x', api_secret: FIRST_SECRET, backup_secret: SECOND_SECRET };
      const id = await insertRow(kind, table, values);
      const changes = await loggedChanges(testDb.adminUrl, LOG_OF[kind], table, id);
      expect(changes.map((c) => c.secret_columns_changed)).toEqual([
        ['backup_secret', 'api_secret'],
      ]);
      expect(changes[0]?.stored).not.toContain(FIRST_SECRET);
      expect(changes[0]?.stored).not.toContain(SECOND_SECRET);
    },
  );

  it('refuses to undeclare the secret columns of platform.account', async () => {
    await expect(
      asMigrator(
        testDb.adminUrl,
        `perform platform.enable_global_table('platform.account', '{password_hash}')`,
      ),
    ).rejects.toThrow(/already declares secret column mfa_secret_enc, which cannot be undeclared/);
    await expect(
      asMigrator(testDb.adminUrl, `perform platform.enable_global_table('platform.account')`),
    ).rejects.toThrow(/already declares secret column mfa_secret_enc, password_hash, which/);
  });

  it('shows in AuditService.history which declared secret columns a change set', async () => {
    const table = 'platform.tenant_history_probe';
    await createTable('tenant', table);
    const id = await insertRow('tenant', table, { label: 'first', api_secret: FIRST_SECRET });
    await updateRow('tenant', table, id, { api_secret: SECOND_SECRET });
    const audit = new AuditService(tenantDb);
    // @ts-expect-error -- made by this test, the probe table is not among the generated tables history accepts.
    const history = await audit.history(ctxFor(school), table, id);
    expect(history.map((e) => [e.action, e.secret_columns_changed])).toEqual([
      ['insert', ['api_secret']],
      ['update', ['api_secret']],
    ]);
    // Without the secret, the update's rows are the same: only secret_columns_changed shows what changed.
    expect(history[1]?.old_row).toEqual(history[1]?.new_row);
  });

  it.each([
    ['enable_tenant_table', 'id uuid primary key, institution_id uuid not null, api_secret text'],
    ['enable_global_table', 'id uuid primary key, api_secret text'],
  ])('%s refuses to declare a secret column the table does not have', async (fn, columns) => {
    await expect(
      query(
        testDb.adminUrl,
        `do $$ begin
           create temp table candidate (${columns});
           perform platform.${fn}('candidate', '{api_secret,api_key}');
         end $$`,
      ),
    ).rejects.toThrow(/has no column api_key/);
  });

  it.each([
    [
      'has an institution_id column',
      'id uuid primary key, institution_id uuid not null',
      /must not have a column institution_id/,
    ],
    ['has no id', 'label text', /primary key id uuid/],
    ['has an id that is not a uuid', 'id int primary key', /primary key id uuid/],
    ['has an id uuid that is not the primary key', 'id uuid not null', /primary key id uuid/],
  ])('enable_global_table refuses a table that %s', async (_case, columns, error) => {
    await expect(
      query(
        testDb.adminUrl,
        `do $$ begin
           create temp table candidate (${columns});
           perform platform.enable_global_table('candidate');
         end $$`,
      ),
    ).rejects.toThrow(error);
  });

  it('records each global change once after enable_global_table runs again', async () => {
    await asMigrator(
      testDb.adminUrl,
      `perform platform.enable_global_table('platform.institution')`,
    );
    const other = await seedInstitution(systemDb);
    await setInstitutionStatus(systemDb, other.slug, 'suspended');
    const changes = await loggedChanges(
      testDb.adminUrl,
      GLOBAL_LOG,
      'platform.institution',
      other.id,
    );
    expect(changes.map((c) => c.action)).toEqual(['insert', 'update']);
  });

  it('keeps audit.capture_global() a definer function that no other role can attach', async () => {
    const { rows } = await query(
      testDb.adminUrl,
      `select p.prosecdef as "securityDefiner",
         pg_get_userbyid(p.proowner)::text as owner,
         p.proconfig as config
       from pg_proc p where p.oid = 'audit.capture_global()'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        securityDefiner: true,
        owner: 'visionsis_migrator',
        config: ['search_path=pg_catalog, pg_temp'],
      },
    ]);
    await expect(
      query(
        testDb.url,
        `do $$ begin
           create temp table forged (id uuid primary key);
           create trigger audit_global_capture after insert on forged
             for each row execute function audit.capture_global();
         end $$`,
      ),
    ).rejects.toThrow(/permission denied for function audit\.capture_global/);
  });

  // The actor rule was tightened once already (0006): with one copy, the two logs can never apply different rules.
  it('checks the actor in one function that both audit triggers call', async () => {
    const { rows } = await query(
      testDb.adminUrl,
      `select p.oid::regprocedure::text as function,
         p.prosrc like '%audit.checked_actor()%' as "callsSharedCheck",
         p.prosrc like '%audit actor%' as "checksItself"
       from pg_proc p
       where p.oid in ('audit.capture()'::regprocedure, 'audit.capture_global()'::regprocedure)
       order by 1`,
    );
    expect(rows).toEqual([
      { function: 'audit.capture()', callsSharedCheck: true, checksItself: false },
      { function: 'audit.capture_global()', callsSharedCheck: true, checksItself: false },
    ]);
  });

  it('lets no role but the owner run the audit functions, and keeps one enable_tenant_table', async () => {
    const { rows } = await query(
      testDb.adminUrl,
      `select p.oid::regprocedure::text as function,
         array(
           select case when acl.grantee = 0 then 'public' else pg_get_userbyid(acl.grantee)::text end
           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
           where acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner
         ) as "executeGrantedTo"
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('audit', 'platform')
       order by 1`,
    );
    const functions = functionGrantsSchema.parse(rows);
    expect(functions.filter((f) => f.executeGrantedTo.length > 0)).toEqual([]);
    expect(functions.map((f) => f.function)).toEqual(
      expect.arrayContaining([
        'audit.capture()',
        'audit.capture_global()',
        'audit.checked_actor()',
        'platform.enable_global_table(regclass,text[])',
        'platform.refuse_session_epoch_decrease()',
      ]),
    );
    expect(functions.map((f) => f.function).filter((f) => f.includes('enable_tenant'))).toEqual([
      'platform.enable_tenant_table(regclass,text[])',
    ]);
  });
});
