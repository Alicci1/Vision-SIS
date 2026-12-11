import { z } from 'zod';
import { Crypto } from '../../src/platform/crypto/crypto.service';
import type { MasterKey } from '../../src/platform/crypto/master-key';
import { createDatabase } from '../../src/platform/db/pool';
import { SystemDb } from '../../src/platform/db/system-db';
import { TenantDb } from '../../src/platform/db/tenant-db';
import type { Database } from '../../src/platform/db/types';
import type { InstitutionId } from '../../src/platform/ids';
import { failOnPoolError, query, startTestDb, type TestDb } from './db';
import { masterKeyFrom, randomMasterKeyText } from './master-key';
import { seedInstitution } from './tenancy';

/** From the range reserved for advertising, so never a real person's number. */
export const GOVERNMENT_ID = '987-65-4321';
/** An invented multi-factor secret. */
export const MFA_SECRET = 'JBSWY3DPEHPK3PXP';
export const KEY_TABLE = 'platform.institution_key';
export const CRYPTO_ACTOR = 'system:crypto';
/** The nonce (12 bytes), the encrypted 32-byte key and the tag (16 bytes). */
export const WRAPPED_KEY_BYTES = 60;

const keyRowSchema = z.object({
  id: z.string(),
  wrappedHex: z.string(),
  keyVersion: z.number(),
  bytes: z.number(),
});
/** An institution's stored key row as the superuser reads it. */
export type KeyRow = z.infer<typeof keyRowSchema>;

/**
 * A migrated database with an app-role pool and a superuser pool, and a Crypto over the app role with a random master
 * key, whose text the known-answer tests use to recompute the keys.
 */
export interface CryptoFixture {
  readonly testDb: TestDb;
  readonly database: Database;
  readonly superuserDatabase: Database;
  readonly tenantDb: TenantDb;
  readonly systemDb: SystemDb;
  readonly masterKeyText: string;
  readonly masterKey: MasterKey;
  readonly crypto: Crypto;
  /** Seeds an institution with an invented name and returns its id. */
  newInstitution(): Promise<InstitutionId>;
  /** The institution's stored key rows, read as the superuser. */
  keyRows(institutionId: InstitutionId): Promise<KeyRow[]>;
  /** The institution's one stored key row. Fails the test when there is not exactly one. */
  keyRow(institutionId: InstitutionId): Promise<KeyRow>;
  close(): Promise<void>;
}

/** Starts the database and the pools of a crypto test file. */
export async function startCryptoFixture(): Promise<CryptoFixture> {
  const testDb = await startTestDb();
  const database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
  const superuserDatabase = createDatabase({
    url: testDb.adminUrl,
    onPoolError: failOnPoolError,
  });
  const tenantDb = new TenantDb(database);
  const systemDb = new SystemDb(database);
  const masterKeyText = randomMasterKeyText();
  const masterKey = masterKeyFrom(masterKeyText);

  async function keyRows(institutionId: InstitutionId): Promise<KeyRow[]> {
    const { rows } = await query(
      testDb.adminUrl,
      `select id, encode(wrapped_key, 'hex') as "wrappedHex", key_version as "keyVersion",
         octet_length(wrapped_key) as bytes
       from platform.institution_key where institution_id = $1`,
      [institutionId],
    );
    return z.array(keyRowSchema).parse(rows);
  }

  return {
    testDb,
    database,
    superuserDatabase,
    tenantDb,
    systemDb,
    masterKeyText,
    masterKey,
    crypto: new Crypto(tenantDb, masterKey),
    newInstitution: async () => (await seedInstitution(systemDb)).id,
    keyRows,
    keyRow: async (institutionId) => {
      const rows = await keyRows(institutionId);
      const [row] = rows;
      if (row === undefined || rows.length !== 1) {
        throw new Error(`Expected one key row, found ${String(rows.length)}`);
      }
      return row;
    },
    close: async () => {
      try {
        await Promise.all([database.destroy(), superuserDatabase.destroy()]);
      } finally {
        await testDb.stop();
      }
    },
  };
}

/** How many rows the table holds and how many entries the tenant audit log holds for it, read as the superuser. */
export async function keyTableCounts(
  adminUrl: string,
): Promise<{ readonly keys: number; readonly logged: number }> {
  const { rows } = await query(
    adminUrl,
    `select (select count(*)::int from platform.institution_key) as keys,
       (select count(*)::int from audit.change_log where table_name = $1) as logged`,
    [KEY_TABLE],
  );
  return z.object({ keys: z.number(), logged: z.number() }).parse(rows[0]);
}

/** What the attempt threw or rejected with. Fails the test when it succeeded. */
export async function failureOf(attempt: () => Promise<unknown>): Promise<unknown> {
  try {
    await attempt();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the attempt to fail');
}

/** What the attempt threw. Fails the test when it succeeded. */
export function failureOfSync(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the attempt to fail');
}
