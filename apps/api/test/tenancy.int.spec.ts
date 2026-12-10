import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Database } from '../src/platform/db/types';
import { failOnPoolError, query, startTestDb, type TestDb } from './helpers/db';
import {
  ctxFor,
  insertCampus,
  seedTwoInstitutionsWithCampus,
  type TestInstitution,
} from './helpers/tenancy';

// Far fewer connections than concurrent runs, so connections are reused across institutions.
const POOL_MAX = 4;
const CONCURRENT_RUNS = 40;
const COUNT_CAMPUSES = 'select count(*)::int as n from platform.campus';
const FORGED_INSTITUTION_IDS = [
  '',
  'not-a-uuid',
  "11111111-1111-4111-8111-111111111111' or '1'='1",
];

const sessionStateSchema = z.object({
  pid: z.number(),
  setting: z.string().nullable(),
  actor: z.string().nullable(),
  campuses: z.number(),
});
type SessionState = z.infer<typeof sessionStateSchema>;

/** Which backend ran the query, which institution and actor it had set, and how many campuses it could see. */
async function readSessionState(db: Database): Promise<SessionState> {
  // eslint-disable-next-line no-restricted-syntax -- the test reads the tenant settings to prove where they hold
  const { rows } = await sql`select pg_backend_pid() as pid,
    current_setting('app.institution_id', true) as setting,
    current_setting('app.actor', true) as actor,
    (select count(*)::int from platform.campus) as campuses`.execute(db);
  return sessionStateSchema.parse(rows[0]);
}

/** A one-connection pool, so every query in a test runs on the same backend. */
function createSingleConnectionDatabase(url: string): Database {
  return createDatabase({ url, maxConnections: 1, onPoolError: failOnPoolError });
}

describe('tenancy', () => {
  let testDb: TestDb;
  let database: Database;
  let tenantDb: TenantDb;
  let a: TestInstitution;
  let b: TestInstitution;

  /** Runs SQL as visionsis_app on a fresh connection, outside TenantDb. */
  async function rawAppQuery(text: string): Promise<Record<string, unknown>[]> {
    return (await query(testDb.url, text)).rows;
  }

  /** Runs fn on a one-connection pool after a stray session-level set_config pointed it at institution a. */
  async function withPoisonedConnection(
    fn: (db: Database, pid: number) => Promise<void>,
  ): Promise<void> {
    const single = createSingleConnectionDatabase(testDb.url);
    try {
      // eslint-disable-next-line no-restricted-syntax -- the test deliberately leaves session-level settings behind
      await sql`select set_config('app.institution_id', ${a.id}, false), set_config('app.actor', 'stray', false)`.execute(
        single,
      );
      const poisoned = await readSessionState(single);
      expect(poisoned).toMatchObject({ setting: a.id, actor: 'stray', campuses: 1 });
      await fn(single, poisoned.pid);
    } finally {
      await single.destroy();
    }
  }

  beforeAll(async () => {
    testDb = await startTestDb();
    database = createDatabase({
      url: testDb.url,
      maxConnections: POOL_MAX,
      onPoolError: failOnPoolError,
    });
    tenantDb = new TenantDb(database);
    [a, b] = await seedTwoInstitutionsWithCampus({ systemDb: new SystemDb(database), tenantDb });
  });

  afterAll(async () => {
    try {
      await database.destroy();
    } finally {
      await testDb.stop();
    }
  });

  it('returns only the current institution rows', async () => {
    const seen = await tenantDb.run(ctxFor(a), (trx) =>
      trx.selectFrom('platform.campus').select('institution_id').execute(),
    );
    expect(seen.map((r) => r.institution_id)).toEqual([a.id]);
  });

  it('refuses to write a row for another institution', async () => {
    await expect(
      tenantDb.run(ctxFor(a), (trx) => insertCampus(trx, { institution_id: b.id, name: 'x' })),
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses to move a row to another institution', async () => {
    await expect(
      tenantDb.run(ctxFor(a), (trx) =>
        trx.updateTable('platform.campus').set({ institution_id: b.id }).execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('sees zero tenant rows outside TenantDb.run', async () => {
    // The superuser bypasses row security: the rows are there, the app role just cannot see them.
    expect((await query(testDb.adminUrl, COUNT_CAMPUSES)).rows).toEqual([{ n: 2 }]);
    expect(await rawAppQuery(COUNT_CAMPUSES)).toEqual([{ n: 0 }]);
  });

  it('refuses to write a tenant row outside TenantDb.run', async () => {
    await expect(
      query(
        testDb.url,
        'insert into platform.campus (institution_id, name, time_zone) values ($1, $2, $3)',
        [a.id, 'x', 'UTC'],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('does not leak the setting across pooled connections', async () => {
    const runs = await Promise.all(
      Array.from({ length: CONCURRENT_RUNS }, (_, i) => {
        const institution = i % 2 === 1 ? a : b;
        return tenantDb.run(ctxFor(institution), async (trx) => {
          const rows = await trx.selectFrom('platform.campus').select('institution_id').execute();
          expect(new Set(rows.map((r) => r.institution_id))).toEqual(new Set([institution.id]));
          return { pid: (await readSessionState(trx)).pid, institutionId: institution.id };
        });
      }),
    );
    const institutionsByPid = new Map<number, Set<string>>();
    for (const run of runs) {
      institutionsByPid.set(
        run.pid,
        new Set([...(institutionsByPid.get(run.pid) ?? []), run.institutionId]),
      );
    }
    // Proves the test exercised what it claims: one connection served both institutions.
    expect(institutionsByPid.size).toBeLessThanOrEqual(POOL_MAX);
    expect([...institutionsByPid.values()].some((ids) => ids.size === 2)).toBe(true);
  });

  it('clears the setting before a pooled connection is reused', async () => {
    const single = createSingleConnectionDatabase(testDb.url);
    try {
      const inside = await new TenantDb(single).run(ctxFor(a), readSessionState);
      const after = await readSessionState(single);
      expect(inside).toMatchObject({ setting: a.id, actor: ctxFor(a).actor, campuses: 1 });
      expect(after).toEqual({ pid: inside.pid, setting: '', actor: '', campuses: 0 });
    } finally {
      await single.destroy();
    }
  });

  it('clears the setting when fn throws inside TenantDb.run', async () => {
    const single = createSingleConnectionDatabase(testDb.url);
    try {
      let pid: number | undefined;
      await expect(
        new TenantDb(single).run(ctxFor(a), async (trx) => {
          pid = (await readSessionState(trx)).pid;
          throw new Error('work failed');
        }),
      ).rejects.toThrow('work failed');
      expect(await readSessionState(single)).toEqual({ pid, setting: '', actor: '', campuses: 0 });
    } finally {
      await single.destroy();
    }
  });

  it('SystemDb.run clears a session-level setting left on a pooled connection', async () => {
    await withPoisonedConnection(async (single, pid) => {
      expect(await new SystemDb(single).run(readSessionState)).toEqual({
        pid,
        setting: '',
        actor: '',
        campuses: 0,
      });
    });
  });

  it('TenantDb.run sees only its own institution on a poisoned connection', async () => {
    await withPoisonedConnection(async (single, pid) => {
      const seen = await new TenantDb(single).run(ctxFor(b), async (trx) => ({
        state: await readSessionState(trx),
        institutionIds: (
          await trx.selectFrom('platform.campus').select('institution_id').execute()
        ).map((r) => r.institution_id),
      }));
      expect(seen).toEqual({
        state: { pid, setting: b.id, actor: ctxFor(b).actor, campuses: 1 },
        institutionIds: [b.id],
      });
    });
  });

  it.each(FORGED_INSTITUTION_IDS)(
    'refuses a context whose institution id is %j',
    async (institutionId) => {
      const fn = vi.fn(() => Promise.resolve());
      const forged = { ...ctxFor(a), institutionId };
      // @ts-expect-error -- a forged context must be refused at run time, not only by the type checker
      const attempt = tenantDb.run(forged, fn);
      await expect(attempt).rejects.toThrow(/institution id/);
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it.each(['platform.institution', 'platform.campus'])(
    'refuses delete and truncate on %s to the app role',
    async (table) => {
      await expect(rawAppQuery(`delete from ${table}`)).rejects.toThrow(/permission denied/);
      await expect(rawAppQuery(`truncate ${table}`)).rejects.toThrow(/permission denied/);
    },
  );

  it.each([
    ['has no institution_id', 'id int'],
    ['has a nullable institution_id', 'institution_id uuid'],
    ['has an institution_id that is not a uuid', 'institution_id text not null'],
  ])('enable_tenant_table refuses a table that %s', async (_case, columns) => {
    await expect(
      query(
        testDb.adminUrl,
        `do $$ begin
           create temp table candidate (${columns});
           perform platform.enable_tenant_table('candidate');
         end $$`,
      ),
    ).rejects.toThrow(/institution_id uuid not null/);
  });

  it('enable_tenant_table can run again on a tenant table', async () => {
    // As the owner, the way a later migration re-runs it.
    await query(
      testDb.adminUrl,
      `do $$ begin
         set local role visionsis_migrator;
         perform platform.enable_tenant_table('platform.campus');
       end $$`,
    );
    const { rows } = await query(
      testDb.adminUrl,
      `select c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         (select array_agg(p.polname::text) from pg_policy p where p.polrelid = c.oid) as policies
       from pg_class c where c.oid = 'platform.campus'::regclass`,
    );
    expect(rows).toEqual([{ rls: true, forced: true, policies: ['tenant_isolation'] }]);
    const seen = await tenantDb.run(ctxFor(b), (trx) =>
      trx.selectFrom('platform.campus').select('institution_id').execute(),
    );
    expect(seen.map((r) => r.institution_id)).toEqual([b.id]);
  });
});
