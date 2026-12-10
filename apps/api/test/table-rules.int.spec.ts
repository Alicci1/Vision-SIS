// Table rules: every table with an institution_id column, in every schema, now and in every later phase,
// must be row-secured by institution alone, forced, audited, and closed to delete, truncate and
// trigger changes by the app role.
import { afterAll, expect, it } from 'vitest';
import { z } from 'zod';
import { query, startMigratedDb, type MigratedDb } from './helpers/db';

// The plan's one exception to the audit trigger: the audit log itself. It keeps every other rule.
const AUDIT_LOG_TABLE = 'audit.change_log';
// Tables that exist today, so discovery can never pass by finding nothing.
const KNOWN_TENANT_TABLES = [AUDIT_LOG_TABLE, 'platform.campus'];

// Schemas named pg_* are reserved for the system (catalog, toast, temporary tables).
const TENANT_TABLES_SQL = `select format('%I.%I', n.nspname, c.relname) as name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid
  where a.attname = 'institution_id' and not a.attisdropped
    and c.relkind in ('r', 'p')
    and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  order by 1`;

// eslint-disable-next-line no-restricted-syntax -- the meta-test checks that the policy reads the tenant setting
const TENANT_MATCH = `(institution_id = (NULLIF(current_setting('app.institution_id'::text, true), ''::text))::uuid)`;

const TABLE_FLAGS_SQL = `select c.relrowsecurity as rls,
    c.relforcerowsecurity as forced,
    exists (
      select from pg_policy p
      where p.polrelid = c.oid and p.polname = 'tenant_isolation'
        and p.polpermissive and p.polcmd = '*' and p.polroles = '{0}'::oid[]
        and pg_get_expr(p.polqual, p.polrelid) = $2
        and pg_get_expr(p.polwithcheck, p.polrelid) = $2
    ) as "tenantPolicy",
    -- Permissive policies are combined with OR, so any other one would widen tenant_isolation.
    -- Restrictive policies only narrow it and may be added.
    array(
      select p.polname::text from pg_policy p
      where p.polrelid = c.oid and p.polpermissive
      order by 1
    ) as "permissivePolicies",
    exists (
      select from pg_trigger t
      where t.tgrelid = c.oid and t.tgname = 'audit_capture'
        and t.tgenabled in ('O', 'A')
        and pg_get_triggerdef(t.oid) = format(
          'CREATE TRIGGER audit_capture AFTER INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION audit.capture()',
          n.nspname, c.relname)
    ) as "auditTrigger",
    has_table_privilege('visionsis_app', c.oid, 'DELETE') as "appCanDelete",
    has_table_privilege('visionsis_app', c.oid, 'TRUNCATE') as "appCanTruncate",
    -- The TRIGGER privilege would let the app replace audit_capture with a trigger that records nothing.
    has_table_privilege('visionsis_app', c.oid, 'TRIGGER') as "appCanTrigger"
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.oid = $1::regclass`;

const tableNamesSchema = z.array(z.object({ name: z.string() }));
const tableFlagsSchema = z.object({
  rls: z.boolean(),
  forced: z.boolean(),
  tenantPolicy: z.boolean(),
  permissivePolicies: z.array(z.string()),
  auditTrigger: z.boolean(),
  appCanDelete: z.boolean(),
  appCanTruncate: z.boolean(),
  appCanTrigger: z.boolean(),
});
type TableFlags = z.infer<typeof tableFlagsSchema>;

/** Every table, in every non-system schema, that has an institution_id column. */
async function tenantTables(adminUrl: string): Promise<string[]> {
  const { rows } = await query(adminUrl, TENANT_TABLES_SQL);
  return tableNamesSchema.parse(rows).map((row) => row.name);
}

/** The table's row security, policy, audit trigger and app role privileges, read from the catalog. */
async function tableFlags(adminUrl: string, table: string): Promise<TableFlags> {
  const { rows } = await query(adminUrl, TABLE_FLAGS_SQL, [table, TENANT_MATCH]);
  return tableFlagsSchema.parse(rows[0]);
}

function expectedFlags(table: string): TableFlags {
  return {
    rls: true,
    forced: true,
    tenantPolicy: true,
    permissivePolicies: ['tenant_isolation'],
    auditTrigger: table !== AUDIT_LOG_TABLE,
    appCanDelete: false,
    appCanTruncate: false,
    appCanTrigger: false,
  };
}

/** Starts the database and lists the tables before the tests are collected, so each table gets its own test. */
async function startAndDiscover(): Promise<{ db: MigratedDb; tables: string[] }> {
  const db = await startMigratedDb();
  try {
    return { db, tables: await tenantTables(db.adminUrl) };
  } catch (error: unknown) {
    await db.stop();
    throw error;
  }
}

const { db, tables } = await startAndDiscover();

afterAll(async () => {
  await db.stop();
});

it('discovers the institution-owned tables', () => {
  expect(KNOWN_TENANT_TABLES.filter((table) => !tables.includes(table))).toEqual([]);
});

it.each(tables)('%s follows the tenant table rules', async (table) => {
  expect(await tableFlags(db.adminUrl, table)).toEqual(expectedFlags(table));
});
