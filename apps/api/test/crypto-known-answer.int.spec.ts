// Known answers. Ciphertexts and blind indexes are permanent data, so the formats are pinned here by recomputing them
// with node:crypto alone, from the documented key derivations, additional data and layout:
// - data key: AES-256-GCM under HKDF-SHA-256(master key, wrapping info), additional data institution-key:v1:<id>;
// - value: AES-256-GCM under HKDF(data key, value info), additional data v1:institution:<id>;
// - blind index: HMAC-SHA-256 under HKDF(data key, blind-index info), in hex;
// - global value: AES-256-GCM under HKDF(master key, global info), additional data v1:global.
// A frozen vector, made once from those rules with invented bytes, must still decrypt and match.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { parseInstitutionId, type InstitutionId } from '../src/platform/ids';
import {
  GOVERNMENT_ID,
  KEY_TABLE,
  MFA_SECRET,
  startCryptoFixture,
  type CryptoFixture,
} from './helpers/crypto';
import { sealedBytesOf } from './helpers/crypto-values';
import { masterKeyFrom } from './helpers/master-key';
import { ctxFor, seedInstitution } from './helpers/tenancy';

const WRAPPING_INFO = 'visionsis/v1/institution-key-wrapping';
const INSTITUTION_VALUE_INFO = 'visionsis/v1/institution-value';
const BLIND_INDEX_INFO = 'visionsis/v1/blind-index';
const GLOBAL_VALUE_INFO = 'visionsis/v1/global-value';
const GLOBAL_CONTEXT = 'v1:global';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
// GOVERNMENT_ID as blind indexes normalise it.
const NORMALISED_GOVERNMENT_ID = '987654321';

// Made once from the rules above: master key bytes 0x00 to 0x1f, data key 0x20 to 0x3f, nonces from 0x40, 0x50 and
// 0x60, for an invented institution. Test-only: none of this is a real key or a real person's number.
const FROZEN = {
  masterKey: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
  institutionId: '3f6d1c2a-8b4e-4c7d-9a1f-5e2b7c9d0a14',
  wrappedKey:
    '404142434445464748494a4b22a3a79d62b21e2c0741c881e89751cf5ea3e818224f1cdc7a8bfc6d4db740a9f883247d57a32aac23f55682450009f2',
  value: 'v1.UFFSU1RVVldYWVpb.HVJzl2y8ZRqiP9O7bOZX1UMEyisbOH3BzBeV',
  globalValue: 'v1.YGFiY2RlZmdoaWpr.5KdPaj_lgzZLk4MVxYTgEWX4r0vaxuiwO7lUgvCMQ44',
  blindIndex: '7dfa73f2f76e1ae9247abcb8abe3900865e266feff82f2d15d9d3866f6603e66',
} as const;

function hkdf(parent: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', parent, Buffer.alloc(0), info, KEY_BYTES));
}

/** Opens nonce, ciphertext and tag with AES-256-GCM, or null when they are not authentic for this key and data. */
function open(key: Buffer, sealed: Buffer, additionalData: string): Buffer | null {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, NONCE_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(additionalData, 'utf8'));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  const opened = decipher.update(sealed.subarray(NONCE_BYTES, sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([opened, decipher.final()]);
  } catch {
    return null;
  }
}

/** Seals text as a v1 value, the way the documented format says. */
function sealAsV1(key: Buffer, plaintext: string, additionalData: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(additionalData, 'utf8'));
  const body = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `v1.${nonce.toString('base64url')}.${body.toString('base64url')}`;
}

function wrappingContext(institutionId: InstitutionId): string {
  return `institution-key:v1:${institutionId}`;
}

function valueContext(institutionId: InstitutionId): string {
  return `v1:institution:${institutionId}`;
}

describe('crypto known answers', () => {
  let fx: CryptoFixture;
  let c: Crypto;
  let master: Buffer;
  let a: InstitutionId;
  let b: InstitutionId;

  beforeAll(async () => {
    fx = await startCryptoFixture();
    c = fx.crypto;
    master = Buffer.from(fx.masterKeyText, 'base64');
    a = await fx.newInstitution();
    b = await fx.newInstitution();
    await c.forWriting(a);
  });

  afterAll(async () => {
    await fx.close();
  });

  async function wrappedKeyOf(institutionId: InstitutionId): Promise<Buffer> {
    return Buffer.from((await fx.keyRow(institutionId)).wrappedHex, 'hex');
  }

  /** The institution's data key, unwrapped here by the documented rule. Fails the test when that does not open it. */
  async function dataKeyOf(institutionId: InstitutionId): Promise<Buffer> {
    const key = open(
      hkdf(master, WRAPPING_INFO),
      await wrappedKeyOf(institutionId),
      wrappingContext(institutionId),
    );
    if (key === null) {
      throw new Error('Expected the stored key to unwrap under HKDF(master key, wrapping info)');
    }
    return key;
  }

  it('stores the data key wrapped under HKDF(master key, wrapping info), bound to its institution', async () => {
    const wrapped = await wrappedKeyOf(a);
    expect((await dataKeyOf(a)).length).toBe(KEY_BYTES);
    const wrappingKey = hkdf(master, WRAPPING_INFO);
    const wrong: [string, Buffer, string][] = [
      ['the raw master key', master, wrappingContext(a)],
      ['the global key', hkdf(master, GLOBAL_VALUE_INFO), wrappingContext(a)],
      ["another institution's binding", wrappingKey, wrappingContext(b)],
      ['no binding', wrappingKey, ''],
    ];
    for (const [name, key, context] of wrong) {
      expect(open(key, wrapped, context), name).toBeNull();
    }
  });

  it('seals values under HKDF(data key, value info), with the version and institution as additional data', async () => {
    const dataKey = await dataKeyOf(a);
    const valueKey = hkdf(dataKey, INSTITUTION_VALUE_INFO);
    const sealed = sealedBytesOf(await c.encrypt(a, GOVERNMENT_ID));
    expect(open(valueKey, sealed, valueContext(a))?.toString('utf8')).toBe(GOVERNMENT_ID);
    const wrong: [string, Buffer, string][] = [
      ['the raw data key', dataKey, valueContext(a)],
      ['the blind-index key', hkdf(dataKey, BLIND_INDEX_INFO), valueContext(a)],
      ['data without the institution', valueKey, 'v1:institution:'],
      ['data without the version', valueKey, `institution:${a}`],
      ["another institution's data", valueKey, valueContext(b)],
      ['the global data', valueKey, GLOBAL_CONTEXT],
    ];
    for (const [name, key, context] of wrong) {
      expect(open(key, sealed, context), name).toBeNull();
    }
    const sealedHere = sealAsV1(valueKey, 'sealed by the test', valueContext(a));
    expect(await c.decrypt(a, sealedHere)).toBe('sealed by the test');
  });

  it('makes the blind index as HMAC-SHA-256 under HKDF(data key, blind-index info)', async () => {
    const blindIndexKey = hkdf(await dataKeyOf(a), BLIND_INDEX_INFO);
    const expected = createHmac('sha256', blindIndexKey)
      .update(NORMALISED_GOVERNMENT_ID, 'utf8')
      .digest('hex');
    expect(await c.blindIndex(a, GOVERNMENT_ID)).toBe(expected);
  });

  it('seals global values under HKDF(master key, global info), with the global additional data', () => {
    const globalKey = hkdf(master, GLOBAL_VALUE_INFO);
    const sealed = sealedBytesOf(c.encryptGlobal(MFA_SECRET));
    expect(open(globalKey, sealed, GLOBAL_CONTEXT)?.toString('utf8')).toBe(MFA_SECRET);
    const wrong: [string, Buffer, string][] = [
      ['the raw master key', master, GLOBAL_CONTEXT],
      ['the wrapping key', hkdf(master, WRAPPING_INFO), GLOBAL_CONTEXT],
      ['data without the version', globalKey, 'global'],
      ["an institution's data", globalKey, valueContext(a)],
    ];
    for (const [name, key, context] of wrong) {
      expect(open(key, sealed, context), name).toBeNull();
    }
    expect(c.decryptGlobal(sealAsV1(globalKey, 'sealed by the test', GLOBAL_CONTEXT))).toBe(
      'sealed by the test',
    );
  });

  it('still opens the frozen vector and gives its blind index', async () => {
    const institution = parseInstitutionId(FROZEN.institutionId);
    await seedInstitution(fx.systemDb, { id: institution });
    await fx.tenantDb.run(ctxFor({ id: institution }), (trx) =>
      trx
        .insertInto(KEY_TABLE)
        .values({ institution_id: institution, wrapped_key: Buffer.from(FROZEN.wrappedKey, 'hex') })
        .execute(),
    );
    const frozen = new Crypto(fx.tenantDb, masterKeyFrom(FROZEN.masterKey));
    const cipher = await frozen.forReading(institution);
    expect(cipher.decrypt(FROZEN.value)).toBe(GOVERNMENT_ID);
    expect(cipher.blindIndex(GOVERNMENT_ID)).toBe(FROZEN.blindIndex);
    expect(frozen.decryptGlobal(FROZEN.globalValue)).toBe(MFA_SECRET);
  });
});
