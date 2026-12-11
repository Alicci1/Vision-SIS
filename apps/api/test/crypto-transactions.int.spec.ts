// Encryption inside a caller's transaction. Resolving a cipher reads (or on first use makes) the institution's key in a
// transaction of its own, so it happens before the caller opens one; the cipher then does no database work inside it.
// Used that way, more callers than the pool holds all finish, first uses included. The pool's wait limit, which turns
// an exhausted pool into an error instead of a freeze: pool.int.spec.ts.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { createDatabase } from '../src/platform/db/pool';
import { TenantDb } from '../src/platform/db/tenant-db';
import { startCryptoFixture, type CryptoFixture } from './helpers/crypto';
import { failOnPoolError } from './helpers/db';
import { ctxFor } from './helpers/tenancy';

const SMALL_POOL = 2;
const CALLERS = 4 * SMALL_POOL;
// How long each caller's transaction holds its connection, as real work would.
const HOLD_SECONDS = 0.05;

describe('crypto in transactions', () => {
  let fx: CryptoFixture;

  beforeAll(async () => {
    fx = await startCryptoFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  it('lets more callers than the pool holds resolve a cipher first, then encrypt inside their transactions', async () => {
    const small = createDatabase({
      url: fx.testDb.url,
      maxConnections: SMALL_POOL,
      onPoolError: failOnPoolError,
    });
    try {
      const tenantDb = new TenantDb(small);
      const crypto = new Crypto(tenantDb, fx.masterKey);
      // Both schools are on their first use, so their keys are made while other callers hold transactions.
      const first = await fx.newInstitution();
      const second = await fx.newInstitution();
      const results = await Promise.all(
        Array.from({ length: CALLERS }, async (_, i) => {
          const school = i % 2 === 0 ? first : second;
          const plaintext = `caller value ${String(i)}`;
          const cipher = await crypto.forWriting(school);
          const ciphertext = await tenantDb.run(ctxFor({ id: school }), async (trx) => {
            await sql`select pg_sleep(${HOLD_SECONDS})`.execute(trx);
            return cipher.encrypt(plaintext);
          });
          return { school, plaintext, ciphertext };
        }),
      );
      expect(results).toHaveLength(CALLERS);
      for (const { school, plaintext, ciphertext } of results) {
        expect(await crypto.decrypt(school, ciphertext)).toBe(plaintext);
      }
      expect(await fx.keyRows(first)).toHaveLength(1);
      expect(await fx.keyRows(second)).toHaveLength(1);
    } finally {
      await small.destroy();
    }
  });
});
