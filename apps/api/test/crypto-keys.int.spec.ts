// Institution data keys in platform.institution_key. A key is made on the institution's first use for writing, once
// even when first uses race, recorded in the audit log as system:crypto with the wrapped key left out. Reading never
// makes one: a missing key is reported, not replaced. A key that does not unwrap, or has another version, is refused.
// The app role reads only its own institution's key and can never change, delete or add a second one.
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Tx } from '../src/platform/db/types';
import type { InstitutionId } from '../src/platform/ids';
import { loggedChanges, loggedColumns, TENANT_LOG } from './helpers/audit-log';
import {
  CRYPTO_ACTOR,
  failureOf,
  GOVERNMENT_ID,
  KEY_TABLE,
  keyTableCounts,
  startCryptoFixture,
  WRAPPED_KEY_BYTES,
  type CryptoFixture,
} from './helpers/crypto';
import { expectKeyRefused, secretsIn } from './helpers/crypto-values';
import { query } from './helpers/db';
import { randomMasterKey } from './helpers/master-key';
import { ctxFor } from './helpers/tenancy';

const RACING_USES = 3;
const POLL_INTERVAL_MS = 20;
const POLL_ATTEMPTS = 250;
const countSchema = z.object({ n: z.number() });

/** The values of settled promises. Fails the test, with the reason, when any was rejected. */
function valuesOf<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  return results.map((result) => {
    if (result.status === 'rejected') {
      throw new Error('Expected every racing use to succeed', { cause: result.reason });
    }
    return result.value;
  });
}

describe('crypto keys', () => {
  let fx: CryptoFixture;
  let c: Crypto;
  let a: InstitutionId;

  beforeAll(async () => {
    fx = await startCryptoFixture();
    c = fx.crypto;
    a = await fx.newInstitution();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** How many connections are waiting for a lock to insert a key. */
  async function keyInsertsWaiting(): Promise<number> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select count(*)::int as n from pg_stat_activity
       where wait_event_type = 'Lock' and query ilike 'insert into%institution_key%'`,
    );
    return countSchema.parse(rows[0]).n;
  }

  async function waitForKeyInsertsWaiting(count: number): Promise<void> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
      if ((await keyInsertsWaiting()) === count) {
        return;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    throw new Error(`Expected ${String(count)} key inserts waiting for the table lock`);
  }

  /** Runs a write to the key table as the app role, for institution a. */
  async function asAppForA(write: (trx: Tx) => Promise<unknown>): Promise<void> {
    await fx.tenantDb.run(ctxFor({ id: a }), async (trx) => {
      await write(trx);
    });
  }

  /** Runs a write as the superuser, inside a tenant transaction for the institution so the audit trigger accepts it. */
  async function asSuperuser(
    institutionId: InstitutionId,
    write: (trx: Tx) => Promise<unknown>,
  ): Promise<void> {
    await new TenantDb(fx.superuserDatabase).run(ctxFor({ id: institutionId }), async (trx) => {
      await write(trx);
    });
  }

  it('makes the data key on first use, once, under system:crypto, with the wrapped key left out of the audit', async () => {
    const school = await fx.newInstitution();
    expect(await fx.keyRows(school)).toEqual([]);
    const ciphertext = await c.encrypt(school, GOVERNMENT_ID);
    await c.blindIndex(school, GOVERNMENT_ID);
    expect(await c.decrypt(school, ciphertext)).toBe(GOVERNMENT_ID);
    const row = await fx.keyRow(school);
    expect(row).toMatchObject({ keyVersion: 1, bytes: WRAPPED_KEY_BYTES });
    const changes = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, KEY_TABLE, row.id);
    expect(
      changes.map((change) => [change.action, change.actor, change.secret_columns_changed]),
    ).toEqual([['insert', CRYPTO_ACTOR, ['wrapped_key']]]);
    expect(changes[0]?.new_row).toMatchObject({
      id: row.id,
      institution_id: school,
      key_version: 1,
    });
    for (const change of changes) {
      expect(loggedColumns(change)).not.toContain('wrapped_key');
      expect(change.stored).not.toContain(row.wrappedHex);
    }
  });

  it('ends with one key and one result when first uses race', async () => {
    const school = await fx.newInstitution();
    const plaintexts = Array.from({ length: RACING_USES }, (_, i) => `racing value ${String(i)}`);
    const superuserDb = new SystemDb(fx.superuserDatabase);
    // Returned inside an object: the transaction must end, releasing the lock, before the uses can finish.
    const { encrypting, indexing } = await superuserDb.run(async (trx) => {
      // Share mode lets every first use read and holds every insert, so each use finds no key and makes its own,
      // and then all of them insert against each other.
      await sql`lock table platform.institution_key in share mode`.execute(trx);
      const started = {
        encrypting: Promise.allSettled(plaintexts.map((plaintext) => c.encrypt(school, plaintext))),
        indexing: Promise.allSettled(plaintexts.map(() => c.blindIndex(school, GOVERNMENT_ID))),
      };
      await waitForKeyInsertsWaiting(2 * RACING_USES);
      return started;
    });
    const ciphertexts = valuesOf(await encrypting);
    const indexes = valuesOf(await indexing);
    const row = await fx.keyRow(school);
    const decrypted = await Promise.all(
      ciphertexts.map((ciphertext) => c.decrypt(school, ciphertext)),
    );
    expect(decrypted).toEqual(plaintexts);
    expect([...new Set(indexes)]).toEqual([await c.blindIndex(school, GOVERNMENT_ID)]);
    const changes = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, KEY_TABLE, row.id);
    expect(changes.map((change) => [change.action, change.actor])).toEqual([
      ['insert', CRYPTO_ACTOR],
    ]);
  });

  it('never writes when reading: a well-formed value for an institution with no key is refused as missing', async () => {
    const ciphertext = await c.encrypt(a, GOVERNMENT_ID);
    const school = await fx.newInstitution();
    const before = await keyTableCounts(fx.testDb.adminUrl);
    for (const attempt of [() => c.decrypt(school, ciphertext), () => c.forReading(school)]) {
      expectKeyRefused(await failureOf(attempt), 'missing', secretsIn(ciphertext));
    }
    expect(await keyTableCounts(fx.testDb.adminUrl)).toEqual(before);
    expect(await fx.keyRows(school)).toEqual([]);
  });

  it('reports a lost key as missing and does not replace it', async () => {
    const school = await fx.newInstitution();
    const ciphertext = await c.encrypt(school, GOVERNMENT_ID);
    const lost = await fx.keyRow(school);
    // Only the superuser can remove a key: as after a restore that left the row behind.
    await query(fx.testDb.adminUrl, 'delete from platform.institution_key where id = $1', [
      lost.id,
    ]);
    const before = await keyTableCounts(fx.testDb.adminUrl);
    expectKeyRefused(await failureOf(() => c.decrypt(school, ciphertext)), 'missing', [
      ...secretsIn(ciphertext),
      lost.wrappedHex,
    ]);
    expect(await keyTableCounts(fx.testDb.adminUrl)).toEqual(before);
    // Put back, the original key opens the value again.
    await asSuperuser(school, (trx) =>
      trx
        .insertInto(KEY_TABLE)
        .values({ institution_id: school, wrapped_key: Buffer.from(lost.wrappedHex, 'hex') })
        .execute(),
    );
    expect(await c.decrypt(school, ciphertext)).toBe(GOVERNMENT_ID);
  });

  it('refuses every use under another master key, and makes no second key', async () => {
    const ciphertext = await c.encrypt(a, GOVERNMENT_ID);
    const before = await fx.keyRows(a);
    const other = new Crypto(fx.tenantDb, randomMasterKey());
    for (const attempt of [
      () => other.decrypt(a, ciphertext),
      () => other.encrypt(a, GOVERNMENT_ID),
      () => other.blindIndex(a, GOVERNMENT_ID),
    ]) {
      expectKeyRefused(await failureOf(attempt), 'not_authentic', [
        ...secretsIn(ciphertext),
        ...before.map((row) => row.wrappedHex),
      ]);
    }
    expect(await fx.keyRows(a)).toEqual(before);
    expect(await c.decrypt(a, ciphertext)).toBe(GOVERNMENT_ID);
  });

  it('refuses a key row copied to another institution', async () => {
    await c.encrypt(a, GOVERNMENT_ID);
    const keyOfA = await fx.keyRow(a);
    const school = await fx.newInstitution();
    // As the superuser: the app role cannot write a key of its own choosing.
    await asSuperuser(school, (trx) =>
      trx
        .insertInto(KEY_TABLE)
        .values({ institution_id: school, wrapped_key: Buffer.from(keyOfA.wrappedHex, 'hex') })
        .execute(),
    );
    expectKeyRefused(await failureOf(() => c.encrypt(school, GOVERNMENT_ID)), 'not_authentic', [
      keyOfA.wrappedHex,
    ]);
    expect(await fx.keyRows(school)).toHaveLength(1);
  });

  it('refuses a stored key of a version it does not read, even one that unwraps', async () => {
    const school = await fx.newInstitution();
    const ciphertext = await c.encrypt(school, GOVERNMENT_ID);
    await asSuperuser(school, (trx) =>
      trx
        .updateTable(KEY_TABLE)
        .set({ key_version: 2 })
        .where('institution_id', '=', school)
        .execute(),
    );
    for (const attempt of [
      () => c.forReading(school),
      () => c.forWriting(school),
      () => c.decrypt(school, ciphertext),
    ]) {
      expectKeyRefused(await failureOf(attempt), 'unsupported_version', secretsIn(ciphertext));
    }
  });

  it("shows the app role none of another institution's key", async () => {
    const other = await fx.newInstitution();
    await c.forWriting(a);
    await c.forWriting(other);
    const seen = await fx.tenantDb.run(ctxFor({ id: other }), async (trx) => ({
      ofA: await trx.selectFrom(KEY_TABLE).select('id').where('institution_id', '=', a).execute(),
      all: await trx.selectFrom(KEY_TABLE).select('institution_id').execute(),
    }));
    expect(seen).toEqual({ ofA: [], all: [{ institution_id: other }] });
  });

  it('lets the app role neither change nor delete a key, nor add a second one', async () => {
    await c.encrypt(a, GOVERNMENT_ID);
    const before = await fx.keyRows(a);
    const replacement = randomBytes(WRAPPED_KEY_BYTES);
    await expect(
      asAppForA((trx) => trx.updateTable(KEY_TABLE).set({ wrapped_key: replacement }).execute()),
    ).rejects.toThrow(/permission denied for table institution_key/);
    await expect(
      asAppForA((trx) => trx.updateTable(KEY_TABLE).set({ key_version: 2 }).execute()),
    ).rejects.toThrow(/permission denied for table institution_key/);
    await expect(asAppForA((trx) => trx.deleteFrom(KEY_TABLE).execute())).rejects.toThrow(
      /permission denied for table institution_key/,
    );
    await expect(
      asAppForA((trx) =>
        trx.insertInto(KEY_TABLE).values({ institution_id: a, wrapped_key: replacement }).execute(),
      ),
    ).rejects.toThrow(/duplicate key value violates unique constraint/);
    await expect(
      asAppForA((trx) =>
        trx
          .insertInto(KEY_TABLE)
          .values({ institution_id: a, wrapped_key: replacement, key_version: 2 })
          .execute(),
      ),
    ).rejects.toThrow(/permission denied for table institution_key/);
    expect(await fx.keyRows(a)).toEqual(before);
  });
});
