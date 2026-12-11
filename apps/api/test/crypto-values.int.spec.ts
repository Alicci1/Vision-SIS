// Encrypting and decrypting values. An institution's values are sealed with AES-256-GCM under a key derived from its
// data key, with the institution bound as additional data; account-level secrets under a key derived from the master
// key. A cipher resolved once encrypts and decrypts with no database work. Every key here is random and every value
// invented. Refusals: crypto-refusals.int.spec.ts. Keys: crypto-keys.int.spec.ts. Formats: crypto-known-answer.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { DecryptionError } from '../src/platform/crypto/crypto-errors';
import { openValue, sealValue } from '../src/platform/crypto/sealed-value';
import { createDatabase } from '../src/platform/db/pool';
import { TenantDb } from '../src/platform/db/tenant-db';
import { parseInstitutionId, type InstitutionId } from '../src/platform/ids';
import { startTestApp, testConfig } from './helpers/app';
import {
  failureOf,
  failureOfSync,
  GOVERNMENT_ID,
  MFA_SECRET,
  startCryptoFixture,
  type CryptoFixture,
} from './helpers/crypto';
import {
  CIPHERTEXT_FORMAT,
  expectInputRefused,
  expectRefused,
  partsOf,
  secretsIn,
} from './helpers/crypto-values';
import { failOnPoolError } from './helpers/db';
import { randomMasterKey } from './helpers/master-key';

const KEY_BYTES = 32;
const LONE_SURROGATE = String.fromCharCode(0xd800);

const ROUND_TRIP_VALUES: [string, string][] = [
  ['an empty value', ''],
  ['letters from several scripts and an emoji', 'José Ñandú 東京 🎓'],
  ['a long value', 'x'.repeat(10_000)],
];

describe('crypto values', () => {
  let fx: CryptoFixture;
  let c: Crypto;
  let a: InstitutionId;
  let b: InstitutionId;

  beforeAll(async () => {
    fx = await startCryptoFixture();
    c = fx.crypto;
    a = await fx.newInstitution();
    b = await fx.newInstitution();
    // Both have a data key, as every institution that has stored a value does: decrypting never makes one.
    await c.forWriting(a);
    await c.forWriting(b);
  });

  afterAll(async () => {
    await fx.close();
  });

  describe('values of an institution', () => {
    it('round-trips', async () => {
      expect(await c.decrypt(a, await c.encrypt(a, '123-45-6789'))).toBe('123-45-6789');
    });

    it.each(ROUND_TRIP_VALUES)('round-trips %s', async (_name, value) => {
      expect(await c.decrypt(a, await c.encrypt(a, value))).toBe(value);
    });

    it('gives different ciphertext each time', async () => {
      expect(await c.encrypt(a, 'x')).not.toBe(await c.encrypt(a, 'x'));
      const first = await c.encrypt(a, GOVERNMENT_ID);
      const second = await c.encrypt(a, GOVERNMENT_ID);
      expect(first).toMatch(CIPHERTEXT_FORMAT);
      expect(second).toMatch(CIPHERTEXT_FORMAT);
      expect(partsOf(first).nonce.equals(partsOf(second).nonce)).toBe(false);
      expect(first).not.toContain(GOVERNMENT_ID);
    });

    it('cannot decrypt with another institution key', async () => {
      await expect(c.decrypt(b, await c.encrypt(a, 'x'))).rejects.toThrow(DecryptionError);
    });

    it('refuses a value moved between institutions, either way', async () => {
      const fromA = await c.encrypt(a, GOVERNMENT_ID);
      const fromB = await c.encrypt(b, GOVERNMENT_ID);
      const keys = [(await fx.keyRow(a)).wrappedHex, (await fx.keyRow(b)).wrappedHex];
      expectRefused(await failureOf(() => c.decrypt(b, fromA)), 'not_authentic', [
        ...secretsIn(fromA),
        ...keys,
      ]);
      expectRefused(await failureOf(() => c.decrypt(a, fromB)), 'not_authentic', [
        ...secretsIn(fromB),
        ...keys,
      ]);
      expect(await c.decrypt(a, fromA)).toBe(GOVERNMENT_ID);
      expect(await c.decrypt(b, fromB)).toBe(GOVERNMENT_ID);
    });

    it('binds a value to the additional data it was sealed with, even under one shared key', () => {
      const sharedKey = randomBytes(KEY_BYTES);
      const sealed = sealValue(sharedKey, GOVERNMENT_ID, `institution:${a}`);
      expect(openValue(sharedKey, sealed, `institution:${a}`)).toBe(GOVERNMENT_ID);
      expectRefused(
        failureOfSync(() => openValue(sharedKey, sealed, `institution:${b}`)),
        'not_authentic',
        secretsIn(sealed),
      );
    });

    it('treats the institution id without regard to case', async () => {
      const upper = parseInstitutionId(a.toUpperCase());
      expect(await c.decrypt(a, await c.encrypt(upper, GOVERNMENT_ID))).toBe(GOVERNMENT_ID);
      expect(await c.decrypt(upper, await c.encrypt(a, GOVERNMENT_ID))).toBe(GOVERNMENT_ID);
      expect(await c.blindIndex(upper, GOVERNMENT_ID)).toBe(await c.blindIndex(a, GOVERNMENT_ID));
    });

    it('reads the stored key again in another instance with the same master key', async () => {
      const ciphertext = await c.encrypt(a, GOVERNMENT_ID);
      const again = new Crypto(fx.tenantDb, fx.masterKey);
      expect(await again.decrypt(a, ciphertext)).toBe(GOVERNMENT_ID);
      expect(await again.blindIndex(a, GOVERNMENT_ID)).toBe(await c.blindIndex(a, GOVERNMENT_ID));
    });

    it('refuses text that is not well-formed, without showing it', async () => {
      const illFormed = `${GOVERNMENT_ID}${LONE_SURROGATE}`;
      expectInputRefused(await failureOf(() => c.encrypt(a, illFormed)), 'ill_formed', []);
      expectInputRefused(
        failureOfSync(() => c.encryptGlobal(illFormed)),
        'ill_formed',
        [],
      );
    });
  });

  describe('cipher handles', () => {
    it('encrypt, decrypt and index with no database work once resolved', async () => {
      // A pool of its own, closed before the ciphers are used: any database work would fail.
      const own = createDatabase({ url: fx.testDb.url, onPoolError: failOnPoolError });
      const ownCrypto = new Crypto(new TenantDb(own), fx.masterKey);
      const writing = await ownCrypto.forWriting(a);
      const reading = await ownCrypto.forReading(a);
      await own.destroy();
      const ciphertext = writing.encrypt(GOVERNMENT_ID);
      expect(ciphertext).toMatch(CIPHERTEXT_FORMAT);
      expect(reading.decrypt(ciphertext)).toBe(GOVERNMENT_ID);
      expect(writing.decrypt(ciphertext)).toBe(GOVERNMENT_ID);
      expect(writing.blindIndex(GOVERNMENT_ID)).toBe(reading.blindIndex(GOVERNMENT_ID));
      expect(await c.decrypt(a, ciphertext)).toBe(GOVERNMENT_ID);
      expect(reading.blindIndex(GOVERNMENT_ID)).toBe(await c.blindIndex(a, GOVERNMENT_ID));
      const fromB = await c.encrypt(b, GOVERNMENT_ID);
      expectRefused(
        failureOfSync(() => reading.decrypt(fromB)),
        'not_authentic',
        secretsIn(fromB),
      );
    });
  });

  describe('global values', () => {
    it('round-trip under a key derived from the master key', () => {
      const first = c.encryptGlobal(MFA_SECRET);
      const second = c.encryptGlobal(MFA_SECRET);
      expect(first).not.toBe(second);
      expect(first).toMatch(CIPHERTEXT_FORMAT);
      expect(first).not.toContain(MFA_SECRET);
      expect(c.decryptGlobal(first)).toBe(MFA_SECRET);
      expect(new Crypto(fx.tenantDb, fx.masterKey).decryptGlobal(second)).toBe(MFA_SECRET);
      for (const [name, value] of ROUND_TRIP_VALUES) {
        expect(c.decryptGlobal(c.encryptGlobal(value)), name).toBe(value);
      }
    });

    it('do not open under another master key', () => {
      const ciphertext = c.encryptGlobal(MFA_SECRET);
      const other = new Crypto(fx.tenantDb, randomMasterKey());
      expectRefused(
        failureOfSync(() => other.decryptGlobal(ciphertext)),
        'not_authentic',
        [MFA_SECRET, ...secretsIn(ciphertext)],
      );
    });

    it('are kept apart from values of an institution', async () => {
      const global = c.encryptGlobal(MFA_SECRET);
      const scoped = await c.encrypt(a, MFA_SECRET);
      expectRefused(await failureOf(() => c.decrypt(a, global)), 'not_authentic', [
        MFA_SECRET,
        ...secretsIn(global),
      ]);
      expectRefused(
        failureOfSync(() => c.decryptGlobal(scoped)),
        'not_authentic',
        [MFA_SECRET, ...secretsIn(scoped)],
      );
    });
  });

  it('is provided by the app, from the configured master key, and logs nothing it handles', async () => {
    const config = testConfig(fx.testDb);
    const app = await startTestApp({ config });
    try {
      const school = await fx.newInstitution();
      const appCrypto = app.get(Crypto);
      const ciphertext = await appCrypto.encrypt(school, GOVERNMENT_ID);
      const global = appCrypto.encryptGlobal(MFA_SECRET);
      const configured = new Crypto(fx.tenantDb, config.VISIONSIS_MASTER_KEY);
      expect(await configured.decrypt(school, ciphertext)).toBe(GOVERNMENT_ID);
      expect(configured.decryptGlobal(global)).toBe(MFA_SECRET);
      const logged = app.logger.allText();
      const wrapped = (await fx.keyRow(school)).wrappedHex;
      for (const secret of [GOVERNMENT_ID, MFA_SECRET, ciphertext, global, wrapped]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      await app.close();
    }
  });
});
