// Table rules: every table in every schema, now and in every later phase, follows one of two sets of rules.
// - A table with an institution_id column must be row-secured by institution alone, forced, audited in
//   audit.change_log, and closed to delete, truncate and trigger changes by the app role.
// - A table without one is global: audited in audit.global_change_log, and closed to delete, truncate and trigger
//   changes by the app role.
// In both, a column named like a secret must be declared secret on the table's audit trigger, so that neither log
// ever holds its value, and only such a column may be. The exceptions to the audit triggers are the plan's, listed
// below, and keep every other rule.
import { afterAll, expect, it } from 'vitest';
import { z } from 'zod';
import { query, startMigratedDb, type MigratedDb } from './helpers/db';

// The plan's only exceptions to the tenant audit trigger: the audit log itself, and sessions.
const TENANT_AUDIT_EXCEPTIONS = ['audit.change_log', 'platform.session'];
// The plan's only exceptions to the global audit trigger: the sign-in counters, the migration runner's bookkeeping,
// and the tables in the audit schema.
const GLOBAL_AUDIT_EXCEPTIONS = ['platform.schema_migration', 'platform.sign_in_throttle'];
const AUDIT_SCHEMA = 'audit';
// Tables that exist today, so discovery can never pass by finding nothing.
const KNOWN_TENANT_TABLES = [...TENANT_AUDIT_EXCEPTIONS, 'platform.campus', 'platform.membership'];
const KNOWN_GLOBAL_TABLES = [
  ...GLOBAL_AUDIT_EXCEPTIONS,
  'audit.global_change_log',
  'platform.account',
  'platform.institution',
];

const TENANT_TRIGGER = { name: 'audit_capture', fn: 'audit.capture' };
const GLOBAL_TRIGGER = { name: 'audit_global_capture', fn: 'audit.capture_global' };
type AuditTrigger = typeof TENANT_TRIGGER;

// Schemas named pg_* are reserved for the system (catalog, toast, temporary tables).
const TABLES_SQL = `select format('%I.%I', n.nspname, c.relname) as name,
    n.nspname as schema,
    exists (
      select from pg_attribute a
      where a.attrelid = c.oid and a.attname = 'institution_id' and not a.attisdropped
    ) as "institutionOwned"
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p')
    and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  order by 1`;

// eslint-disable-next-line no-restricted-syntax -- the meta-test checks that the policy reads the tenant setting
const TENANT_MATCH = `(institution_id = (NULLIF(current_setting('app.institution_id'::text, true), ''::text))::uuid)`;

// The trigger's arguments name the table's secret columns. The catalog keeps them NUL-terminated in tgargs, which
// encode(..., 'escape') writes as \000.
const TRIGGER_ARGS = `(string_to_array(encode(t.tgargs, 'escape'), '\\000'))[1:t.tgnargs]`;

/**
 * True when the table has exactly the audit trigger its enable function attaches, with the secret columns as its
 * only arguments. The trigger's name and function are the statement parameters given.
 */
function hasAuditTrigger(nameParam: string, functionParam: string): string {
  return `exists (
      select from pg_trigger t
      where t.tgrelid = c.oid and t.tgname = ${nameParam}
        and t.tgenabled in ('O', 'A')
        and pg_get_triggerdef(t.oid) = format(
          'CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION %s(%s)',
          t.tgname, n.nspname, c.relname, ${functionParam}::text,
          array_to_string(array(
            select quote_literal(a.arg)
            from unnest(${TRIGGER_ARGS}) with ordinality as a (arg, position)
            order by a.position
          ), ', '))
    )`;
}

const APP_PRIVILEGES = `has_table_privilege('visionsis_app', c.oid, 'DELETE') as "appCanDelete",
    has_table_privilege('visionsis_app', c.oid, 'TRUNCATE') as "appCanTruncate",
    -- The TRIGGER privilege would let the app replace the audit trigger with one that records nothing.
    has_table_privilege('visionsis_app', c.oid, 'TRIGGER') as "appCanTrigger"`;

const TENANT_FLAGS_SQL = `select c.relrowsecurity as rls,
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
    ${hasAuditTrigger('$3', '$4')} as "auditTrigger",
    ${APP_PRIVILEGES}
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.oid = $1::regclass`;

const GLOBAL_FLAGS_SQL = `select ${hasAuditTrigger('$2', '$3')} as "auditTrigger",
    ${APP_PRIVILEGES}
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.oid = $1::regclass`;

// A column is named like a secret when it ends in _hash or _enc, starts with wrapped_, or contains secret, password,
// token or private_key. Not every name ending in _key: adapter_key and permission_key are ordinary.
const SECRET_NAME = `'(_hash$|_enc$|^wrapped_|secret|password|token|private_key)'`;

// Both ways round: every column named like a secret is declared, and every declared name is a column named like a
// secret. The second keeps the trigger's arguments from leaving an ordinary column's values out of the log.
const SECRET_COLUMNS_SQL = `select
    array(
      select a.attname::text from pg_attribute a
      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        and a.attname ~* ${SECRET_NAME}
        and a.attname <> all (coalesce(declared.columns, '{}'))
      order by 1
    ) as "undeclared",
    array(
      select arg from unnest(coalesce(declared.columns, '{}')) arg
      where not exists (
        select from pg_attribute a
        where a.attrelid = c.oid and a.attname = arg and a.attnum > 0 and not a.attisdropped
      )
      order by 1
    ) as "notColumns",
    array(
      select arg from unnest(coalesce(declared.columns, '{}')) arg
      where arg !~* ${SECRET_NAME}
      order by 1
    ) as "notNamedLikeSecrets"
  from pg_class c
  left join lateral (
    select ${TRIGGER_ARGS} as columns from pg_trigger t where t.tgrelid = c.oid and t.tgname = $2
  ) declared on true
  where c.oid = $1::regclass`;

const tableListSchema = z.array(
  z.object({ name: z.string(), schema: z.string(), institutionOwned: z.boolean() }),
);
const appPrivilegesSchema = z.object({
  appCanDelete: z.boolean(),
  appCanTruncate: z.boolean(),
  appCanTrigger: z.boolean(),
});
const globalFlagsSchema = appPrivilegesSchema.extend({ auditTrigger: z.boolean() });
const tenantFlagsSchema = globalFlagsSchema.extend({
  rls: z.boolean(),
  forced: z.boolean(),
  tenantPolicy: z.boolean(),
  permissivePolicies: z.array(z.string()),
});
const secretColumnsSchema = z.object({
  undeclared: z.array(z.string()),
  notColumns: z.array(z.string()),
  notNamedLikeSecrets: z.array(z.string()),
});
type TenantFlags = z.infer<typeof tenantFlagsSchema>;
type GlobalFlags = z.infer<typeof globalFlagsSchema>;
type TableList = z.infer<typeof tableListSchema>;

/** Every table in every non-system schema, and whether it has an institution_id column. */
async function allTables(adminUrl: string): Promise<TableList> {
  const { rows } = await query(adminUrl, TABLES_SQL);
  return tableListSchema.parse(rows);
}

/** The table's row security, policy, tenant audit trigger and app role privileges, read from the catalog. */
async function tenantFlags(adminUrl: string, table: string): Promise<TenantFlags> {
  const { rows } = await query(adminUrl, TENANT_FLAGS_SQL, [
    table,
    TENANT_MATCH,
    TENANT_TRIGGER.name,
    TENANT_TRIGGER.fn,
  ]);
  return tenantFlagsSchema.parse(rows[0]);
}

/** The table's global audit trigger and app role privileges, read from the catalog. */
async function globalFlags(adminUrl: string, table: string): Promise<GlobalFlags> {
  const { rows } = await query(adminUrl, GLOBAL_FLAGS_SQL, [
    table,
    GLOBAL_TRIGGER.name,
    GLOBAL_TRIGGER.fn,
  ]);
  return globalFlagsSchema.parse(rows[0]);
}

/**
 * The columns named like secrets that the table's audit trigger does not declare, and the declared names that are not
 * a column or not named like a secret.
 */
async function secretColumns(
  adminUrl: string,
  table: string,
  trigger: AuditTrigger,
): Promise<z.infer<typeof secretColumnsSchema>> {
  const { rows } = await query(adminUrl, SECRET_COLUMNS_SQL, [table, trigger.name]);
  return secretColumnsSchema.parse(rows[0]);
}

const CLOSED_TO_APP = { appCanDelete: false, appCanTruncate: false, appCanTrigger: false };

function expectedTenantFlags(table: string): TenantFlags {
  return {
    rls: true,
    forced: true,
    tenantPolicy: true,
    permissivePolicies: ['tenant_isolation'],
    auditTrigger: !TENANT_AUDIT_EXCEPTIONS.includes(table),
    ...CLOSED_TO_APP,
  };
}

function isGlobalAuditException(table: TableList[number]): boolean {
  return table.schema === AUDIT_SCHEMA || GLOBAL_AUDIT_EXCEPTIONS.includes(table.name);
}

/** Starts the database and lists the tables before the tests are collected, so each table gets its own test. */
async function startAndDiscover(): Promise<{ db: MigratedDb; tables: TableList }> {
  const db = await startMigratedDb();
  try {
    return { db, tables: await allTables(db.adminUrl) };
  } catch (error: unknown) {
    await db.stop();
    throw error;
  }
}

const { db, tables } = await startAndDiscover();
const tenantTables = tables.filter((table) => table.institutionOwned);
const globalTables = tables.filter((table) => !table.institutionOwned);
const auditedTables: [string, AuditTrigger][] = [
  ...tenantTables
    .filter((table) => !TENANT_AUDIT_EXCEPTIONS.includes(table.name))
    .map((table): [string, AuditTrigger] => [table.name, TENANT_TRIGGER]),
  ...globalTables
    .filter((table) => !isGlobalAuditException(table))
    .map((table): [string, AuditTrigger] => [table.name, GLOBAL_TRIGGER]),
];

afterAll(async () => {
  await db.stop();
});

it('discovers the institution-owned tables', () => {
  const found = tenantTables.map((table) => table.name);
  expect(KNOWN_TENANT_TABLES.filter((table) => !found.includes(table))).toEqual([]);
});

it('discovers the global tables', () => {
  const found = globalTables.map((table) => table.name);
  expect(KNOWN_GLOBAL_TABLES.filter((table) => !found.includes(table))).toEqual([]);
});

it.each(tenantTables.map((table) => table.name))(
  '%s follows the tenant table rules',
  async (table) => {
    expect(await tenantFlags(db.adminUrl, table)).toEqual(expectedTenantFlags(table));
  },
);

it.each(globalTables)('$name follows the global table rules', async (table) => {
  expect(await globalFlags(db.adminUrl, table.name)).toEqual({
    auditTrigger: !isGlobalAuditException(table),
    ...CLOSED_TO_APP,
  });
});

it.each(auditedTables)(
  '%s declares exactly its columns named like a secret on its audit trigger',
  async (table, trigger) => {
    expect(await secretColumns(db.adminUrl, table, trigger)).toEqual({
      undeclared: [],
      notColumns: [],
      notNamedLikeSecrets: [],
    });
  },
);
