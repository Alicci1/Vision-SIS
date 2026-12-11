// platform.oidc_provider: one institution's single sign-on provider. A tenant table (row security, audit trigger), with
// client_secret_enc declared secret, at most one enabled provider per school, and read-only for the app role.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startAuthFixture, type AuthFixture } from './helpers/auth';
import { GLOBAL_LOG, loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { query } from './helpers/db';
import { addProvider, CCI_CLIENT, OAK_CLIENT, updateProvider } from './helpers/oidc';
import { ctxFor, seedInstitution, TEST_ACTOR } from './helpers/tenancy';

const TABLE = 'platform.oidc_provider';
const ISSUER = 'https://login.example.test/tenant-1/v2.0';
const UNIQUE_VIOLATION =
  /duplicate key value violates unique constraint "oidc_provider_one_enabled"/;
const PERMISSION_DENIED = /permission denied for table oidc_provider/;

const providerRowSchema = z.object({ client_secret_enc: z.string() });

describe('the single sign-on provider table', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  it('keeps the client secret, plain or sealed, out of both audit logs', async () => {
    const school = await seedInstitution(fx.systemDb);
    const id = await addProvider(fx, school, { issuer: ISSUER, client: CCI_CLIENT });
    await updateProvider(fx, school, id, { enabled: false });
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select client_secret_enc from platform.oidc_provider where id = $1',
      [id],
    );
    const { client_secret_enc: sealed } = providerRowSchema.parse(rows[0]);
    expect(sealed).not.toContain(CCI_CLIENT.clientSecret);
    const changes = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, TABLE, id);
    expect(
      changes.map((change) => [change.action, change.actor, change.secret_columns_changed]),
    ).toEqual([
      ['insert', TEST_ACTOR, ['client_secret_enc']],
      ['update', TEST_ACTOR, []],
    ]);
    for (const change of changes) {
      expect(change.stored).not.toContain(CCI_CLIENT.clientSecret);
      expect(change.stored).not.toContain(sealed);
      expect(Object.keys(change.new_row ?? {})).not.toContain('client_secret_enc');
    }
    const everywhere = await query(
      fx.testDb.adminUrl,
      `select count(*)::int as n from (
         select to_jsonb(e)::text as t from ${TENANT_LOG} e
         union all select to_jsonb(g)::text from ${GLOBAL_LOG} g
       ) logs where strpos(t, $1) > 0 or strpos(t, $2) > 0`,
      [CCI_CLIENT.clientSecret, sealed],
    );
    expect(everywhere.rows).toEqual([{ n: 0 }]);
  });

  it('allows at most one enabled provider per school that is not archived', async () => {
    const school = await seedInstitution(fx.systemDb);
    const other = await seedInstitution(fx.systemDb);
    const first = await addProvider(fx, school, { issuer: ISSUER, client: CCI_CLIENT });
    await expect(addProvider(fx, school, { issuer: ISSUER, client: OAK_CLIENT })).rejects.toThrow(
      UNIQUE_VIOLATION,
    );
    // Disabled or archived rows may sit beside it, and another school has its own.
    await addProvider(fx, school, { issuer: ISSUER, client: OAK_CLIENT, enabled: false });
    await addProvider(fx, other, { issuer: ISSUER, client: OAK_CLIENT });
    await updateProvider(fx, school, first, { archivedAt: new Date('2026-12-01T00:00:00Z') });
    await addProvider(fx, school, { issuer: ISSUER, client: OAK_CLIENT });
  });

  it("lets the app role read only its own school's providers, and change none", async () => {
    const school = await seedInstitution(fx.systemDb);
    const other = await seedInstitution(fx.systemDb);
    const id = await addProvider(fx, school, { issuer: ISSUER, client: CCI_CLIENT });
    await addProvider(fx, other, { issuer: ISSUER, client: OAK_CLIENT });
    const seen = await fx.tenantDb.run(ctxFor(school), (trx) =>
      trx.selectFrom('platform.oidc_provider').select(['id', 'client_id']).execute(),
    );
    expect(seen).toEqual([{ id, client_id: CCI_CLIENT.clientId }]);
    await expect(
      fx.tenantDb.run(ctxFor(school), (trx) =>
        trx
          .insertInto('platform.oidc_provider')
          .values({
            institution_id: school.id,
            issuer: ISSUER,
            client_id: 'app-made',
            client_secret_enc: 'v1.a.b',
          })
          .execute(),
      ),
    ).rejects.toThrow(PERMISSION_DENIED);
    await expect(
      fx.tenantDb.run(ctxFor(school), (trx) =>
        trx
          .updateTable('platform.oidc_provider')
          .set({ enabled: false })
          .where('id', '=', id)
          .execute(),
      ),
    ).rejects.toThrow(PERMISSION_DENIED);
  });
});
