// Values that do not decrypt: tampered with, of another format version, or malformed. Each is refused with a
// DecryptionError for its reason, for an institution's values and for account-level values alike, and the error never
// shows the plaintext, the ciphertext or its parts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Crypto } from '../src/platform/crypto/crypto.service';
import type { InstitutionId } from '../src/platform/ids';
import { failureOf, GOVERNMENT_ID, startCryptoFixture, type CryptoFixture } from './helpers/crypto';
import {
  assemble,
  expectRefused,
  flipBit,
  partsOf,
  secretsIn,
  TAG_BYTES,
} from './helpers/crypto-values';

/** Changes a value the way an attacker might, given another value sealed under the same key. */
type Tamper = (ciphertext: string, other: string) => string;

const TAMPERS: [string, Tamper][] = [
  [
    'a changed bit in the encrypted text',
    (ct) => assemble({ ...partsOf(ct), body: flipBit(partsOf(ct).body, 0) }),
  ],
  [
    'a changed bit in the tag',
    (ct) => {
      const { body } = partsOf(ct);
      return assemble({ ...partsOf(ct), body: flipBit(body, body.length - 1) });
    },
  ],
  [
    'a changed bit in the nonce',
    (ct) => assemble({ ...partsOf(ct), nonce: flipBit(partsOf(ct).nonce, 0) }),
  ],
  [
    'a byte cut from the tag',
    (ct) => {
      const { body } = partsOf(ct);
      return assemble({ ...partsOf(ct), body: body.subarray(0, body.length - 1) });
    },
  ],
  [
    'the nonce of another value',
    (ct, other) => assemble({ ...partsOf(ct), nonce: partsOf(other).nonce }),
  ],
  [
    'the encrypted text of another value',
    (ct, other) => assemble({ ...partsOf(ct), body: partsOf(other).body }),
  ],
];

const WRONG_VERSIONS = ['v2', 'v0', 'V1', 'v1 ', '1', ''];

const MALFORMED: [string, (ciphertext: string) => string][] = [
  ['an empty string', () => ''],
  ['the version alone', () => 'v1'],
  ['empty parts', () => 'v1..'],
  ['no encrypted text', (ct) => ct.slice(0, ct.lastIndexOf('.'))],
  ['an extra part', (ct) => `${ct}.AAAA`],
  ['the plaintext itself', () => GOVERNMENT_ID],
  ['a character outside base64url', (ct) => `${ct.slice(0, -1)}+`],
  ['padding', (ct) => `${ct}=`],
  ['a line break', (ct) => `${ct}\n`],
  [
    'a nonce one byte short',
    (ct) => assemble({ ...partsOf(ct), nonce: partsOf(ct).nonce.subarray(1) }),
  ],
  [
    'a nonce one byte long',
    (ct) =>
      assemble({ ...partsOf(ct), nonce: Buffer.concat([partsOf(ct).nonce, Buffer.alloc(1)]) }),
  ],
  [
    'encrypted text shorter than a tag',
    (ct) => assemble({ ...partsOf(ct), body: partsOf(ct).body.subarray(0, TAG_BYTES - 1) }),
  ],
];

const SCOPES = ['institution', 'global'] as const;
type Scope = (typeof SCOPES)[number];

interface ScopeOps {
  readonly encrypt: (plaintext: string) => Promise<string>;
  readonly decrypt: (ciphertext: string) => Promise<string>;
}

describe('crypto refusals', () => {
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

  /** Encryption and decryption for each scope: institution a's values, and account-level values. */
  function scopes(): Record<Scope, ScopeOps> {
    return {
      institution: {
        encrypt: (plaintext) => c.encrypt(a, plaintext),
        decrypt: (ciphertext) => c.decrypt(a, ciphertext),
      },
      global: {
        encrypt: (plaintext) => Promise.resolve(c.encryptGlobal(plaintext)),
        decrypt: (ciphertext) => Promise.resolve(c.decryptGlobal(ciphertext)),
      },
    };
  }

  function encryptIn(scope: Scope, plaintext: string): Promise<string> {
    return scopes()[scope].encrypt(plaintext);
  }

  function decryptIn(scope: Scope, ciphertext: string): Promise<string> {
    return scopes()[scope].decrypt(ciphertext);
  }

  it.each(
    SCOPES.flatMap((scope) =>
      TAMPERS.map(([name, tamper]): [Scope, string, Tamper] => [scope, name, tamper]),
    ),
  )('refuses a %s value with %s', async (scope, _name, tamper) => {
    const ciphertext = await encryptIn(scope, GOVERNMENT_ID);
    const other = await encryptIn(scope, 'another invented value');
    const tampered = tamper(ciphertext, other);
    expect(tampered).not.toBe(ciphertext);
    expectRefused(await failureOf(() => decryptIn(scope, tampered)), 'not_authentic', [
      ...secretsIn(ciphertext, tampered),
    ]);
  });

  it.each(
    SCOPES.flatMap((scope) => WRONG_VERSIONS.map((version): [Scope, string] => [scope, version])),
  )('refuses a %s value with the version %j', async (scope, version) => {
    const ciphertext = await encryptIn(scope, GOVERNMENT_ID);
    const relabelled = assemble({ ...partsOf(ciphertext), version });
    expectRefused(
      await failureOf(() => decryptIn(scope, relabelled)),
      'unsupported_version',
      secretsIn(ciphertext, relabelled),
    );
  });

  it.each(
    SCOPES.flatMap((scope) =>
      MALFORMED.map(([name, make]): [Scope, string, (ct: string) => string] => [scope, name, make]),
    ),
  )('refuses a %s value with %s as malformed', async (scope, _name, make) => {
    const ciphertext = await encryptIn(scope, GOVERNMENT_ID);
    const malformed = make(ciphertext);
    expectRefused(
      await failureOf(() => decryptIn(scope, malformed)),
      'malformed',
      secretsIn(ciphertext, malformed),
    );
  });

  it('refuses a malformed value before making a key', async () => {
    const school = await fx.newInstitution();
    expectRefused(await failureOf(() => c.decrypt(school, GOVERNMENT_ID)), 'malformed', []);
    expect(await fx.keyRows(school)).toEqual([]);
  });
});
