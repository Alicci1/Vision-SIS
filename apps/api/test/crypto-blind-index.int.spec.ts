// Blind indexes: HMAC-SHA-256 of a normalised identifier under a key derived from the institution's data key, so an
// encrypted identifier can be found by exact match within one institution. The ways of writing one identifier give one
// index; a blank or ill-formed value is refused, since an index is permanent data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Crypto } from '../src/platform/crypto/crypto.service';
import type { InstitutionId } from '../src/platform/ids';
import {
  failureOf,
  failureOfSync,
  GOVERNMENT_ID,
  startCryptoFixture,
  type CryptoFixture,
} from './helpers/crypto';
import { expectInputRefused } from './helpers/crypto-values';

const BLIND_INDEX_FORMAT = /^[0-9a-f]{64}$/;
const IDENTIFIER = '123-45-6789';
// One identifier written in several ways: grouped, spaced, bare, padded, full-width, with other kinds of space.
const ONE_IDENTIFIER = [
  IDENTIFIER,
  '123 45 6789',
  '123456789',
  '1234-5678-9',
  ' 123-45-6789\n',
  '\uFF11\uFF12\uFF13\uFF0D\uFF14\uFF15\uFF0D\uFF16\uFF17\uFF18\uFF19',
  '123\u00A045\t6789',
];
const ONE_CODE = ['AB-12-CD', 'ab 12 cd', '\uFF21\uFF22\uFF11\uFF12\uFF23\uFF24'];
const OTHER_IDENTIFIERS = ['123-45-6780', '123.45.6789'];
// The same identifier with the dashes word processors and keyboards put in, and an invisible character.
const OTHER_DASHES: [string, string][] = [
  ['en dashes (U+2013)', '123\u201345\u20136789'],
  ['hyphens (U+2010)', '123\u201045\u20106789'],
  ['non-breaking hyphens (U+2011)', '123\u201145\u20116789'],
  ['minus signs (U+2212)', '123\u221245\u22126789'],
  ['a zero-width space (U+200B)', '123-45-\u200B6789'],
];
// Nothing is left of these once normalised.
const BLANK_IDENTIFIERS = ['', ' ', '-', '- -', '\u200B', '\t\u2013\n'];
const LONE_SURROGATE = String.fromCharCode(0xd800);

describe('crypto blind index', () => {
  let fx: CryptoFixture;
  let c: Crypto;
  let a: InstitutionId;
  let b: InstitutionId;

  beforeAll(async () => {
    fx = await startCryptoFixture();
    c = fx.crypto;
    a = await fx.newInstitution();
    b = await fx.newInstitution();
  });

  afterAll(async () => {
    await fx.close();
  });

  it('blind index is stable per institution and differs across institutions', async () => {
    expect(await c.blindIndex(a, 'x')).toBe(await c.blindIndex(a, 'x'));
    expect(await c.blindIndex(a, 'x')).not.toBe(await c.blindIndex(b, 'x'));
    expect(await c.blindIndex(a, GOVERNMENT_ID)).toMatch(BLIND_INDEX_FORMAT);
    expect(await c.blindIndex(a, GOVERNMENT_ID)).not.toBe(await c.blindIndex(b, GOVERNMENT_ID));
  });

  it('gives one index for the ways of writing one identifier', async () => {
    for (const writings of [ONE_IDENTIFIER, ONE_CODE]) {
      const indexes = await Promise.all(writings.map((writing) => c.blindIndex(a, writing)));
      expect(new Set(indexes).size).toBe(1);
    }
  });

  it.each(OTHER_DASHES)(
    'gives 123-45-6789 the same index written with %s',
    async (_name, value) => {
      expect(await c.blindIndex(a, value)).toBe(await c.blindIndex(a, IDENTIFIER));
    },
  );

  it('gives different indexes for different identifiers', async () => {
    const indexes = await Promise.all(
      [IDENTIFIER, ...OTHER_IDENTIFIERS].map((value) => c.blindIndex(a, value)),
    );
    expect(new Set(indexes).size).toBe(1 + OTHER_IDENTIFIERS.length);
  });

  it.each(BLANK_IDENTIFIERS)('refuses the blank identifier %j', async (value) => {
    expectInputRefused(await failureOf(() => c.blindIndex(a, value)), 'empty', []);
    const cipher = await c.forWriting(a);
    expectInputRefused(
      failureOfSync(() => cipher.blindIndex(value)),
      'empty',
      [],
    );
  });

  it('refuses an identifier that is not well-formed text, without showing it', async () => {
    const illFormed = `${GOVERNMENT_ID}${LONE_SURROGATE}`;
    expectInputRefused(await failureOf(() => c.blindIndex(a, illFormed)), 'ill_formed', []);
  });
});
