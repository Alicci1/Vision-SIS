import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../../../tools/migrate';
import { query, startTestDb } from './helpers/db';

const ROLE_ATTRIBUTES_SQL = `select rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin
  from pg_roles where rolname in ('visionsis_app', 'visionsis_migrator') order by rolname`;

describe('database roles', () => {
  it('gives the app role no privileges beyond login and owns nothing', async () => {
    const db = await startTestDb();
    try {
      const { rows } = await query(db.url, ROLE_ATTRIBUTES_SQL);
      expect(rows).toEqual([
        {
          rolname: 'visionsis_app',
          rolsuper: false,
          rolbypassrls: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolinherit: false,
          rolcanlogin: true,
        },
        {
          rolname: 'visionsis_migrator',
          rolsuper: false,
          rolbypassrls: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolinherit: true,
          rolcanlogin: false,
        },
      ]);
      const owned = await query(
        db.url,
        `select count(*)::int as n from pg_class c join pg_roles r on r.oid = c.relowner
         where r.rolname = 'visionsis_app'`,
      );
      expect(owned.rows[0]?.['n']).toBe(0);
    } finally {
      await db.stop();
    }
  });

  it('lets the migrator create schemas and not the app role', async () => {
    const db = await startTestDb();
    try {
      const { rows } = await query(
        db.adminUrl,
        `select rolname, has_database_privilege(rolname, current_database(), 'CREATE') as "createSchema"
         from pg_roles where rolname in ('visionsis_app', 'visionsis_migrator') order by rolname`,
      );
      expect(rows).toEqual([
        { rolname: 'visionsis_app', createSchema: false },
        { rolname: 'visionsis_migrator', createSchema: true },
      ]);
    } finally {
      await db.stop();
    }
  });

  it('removes dangerous attributes from roles that already existed', async () => {
    const container = await new PostgreSqlContainer('postgres:18-alpine').start();
    try {
      const url = container.getConnectionUri();
      await query(url, 'create role visionsis_app login superuser bypassrls inherit');
      await query(url, 'create role visionsis_migrator login bypassrls createrole');
      await applyMigrations(url);
      const { rows } = await query(url, ROLE_ATTRIBUTES_SQL);
      expect(rows.map((row) => [row['rolname'], row['rolsuper'], row['rolbypassrls']])).toEqual([
        ['visionsis_app', false, false],
        ['visionsis_migrator', false, false],
      ]);
    } finally {
      await container.stop();
    }
  });
});
