// Time-based one-time codes as authenticator apps make them: HOTP (RFC 4226) over 30-second time steps counted from
// the Unix epoch (RFC 6238), with HMAC-SHA-1 and 6 digits, and the secret written in RFC 4648 base32. Checked against
// the RFCs' own test vectors. The API's use of them: auth-mfa*.int.spec.ts.
import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode } from '../src/platform/auth/base32';
import { acceptedStep, hotp, newTotpSecret, otpauthUrl, totpStep } from '../src/platform/auth/totp';

// The secret of the RFC 4226 and RFC 6238 SHA-1 vectors: the ASCII bytes of "12345678901234567890".
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const MS_PER_SECOND = 1000;
const STEP_MS = 30_000;
const SECRET_BYTES = 20;
// 20 bytes are 160 bits: 32 base32 characters, with no padding needed.
const SECRET_BASE32_PATTERN = /^[A-Z2-7]{32}$/;

// RFC 4226 appendix D: the 6-digit HOTP values for counters 0 to 9.
const HOTP_VECTORS = [
  '755224',
  '287082',
  '359152',
  '969429',
  '338314',
  '254676',
  '287922',
  '162583',
  '399871',
  '520489',
];

// RFC 6238 appendix B, the SHA-1 rows: Unix time in seconds and the 8-digit TOTP. A 6-digit code is its last six
// digits, since both are the same 31-bit number modulo a power of ten.
const TOTP_VECTORS: [number, string][] = [
  [59, '94287082'],
  [1_111_111_109, '07081804'],
  [1_111_111_111, '14050471'],
  [1_234_567_890, '89005924'],
  [2_000_000_000, '69279037'],
  [20_000_000_000, '65353130'],
];

// RFC 4648 section 10, without the padding.
const BASE32_VECTORS: [string, string][] = [
  ['', ''],
  ['f', 'MY'],
  ['fo', 'MZXQ'],
  ['foo', 'MZXW6'],
  ['foob', 'MZXW6YQ'],
  ['fooba', 'MZXW6YTB'],
  ['foobar', 'MZXW6YTBOI'],
];

// A moment from the RFC 6238 vectors, and the step it falls in.
const NOW = new Date(1_234_567_890 * MS_PER_SECOND);
const NOW_STEP = totpStep(NOW);

describe('one-time codes', () => {
  it.each(HOTP_VECTORS.map((code, counter): [number, string] => [counter, code]))(
    'gives the RFC 4226 code for counter %i',
    (counter, code) => {
      expect(hotp(RFC_SECRET, counter)).toBe(code);
    },
  );

  it.each(TOTP_VECTORS)(
    'gives the RFC 6238 code at %i seconds, to six digits',
    (seconds, eightDigits) => {
      const at = new Date(seconds * MS_PER_SECOND);
      expect(hotp(RFC_SECRET, totpStep(at))).toBe(eightDigits.slice(-6));
    },
  );

  it('steps every 30 seconds from the Unix epoch', () => {
    const moments = [0, STEP_MS - 1, STEP_MS, 2 * STEP_MS - 1, 2 * STEP_MS];
    expect(moments.map((ms) => totpStep(new Date(ms)))).toEqual([0, 0, 1, 1, 2]);
    expect(NOW_STEP).toBe(41_152_263);
  });

  it.each([-1, 0, 1])(
    'accepts the code %i steps from now, and says which step it was',
    (stepsAway) => {
      const step = NOW_STEP + stepsAway;
      expect(acceptedStep(RFC_SECRET, hotp(RFC_SECRET, step), NOW)).toBe(step);
    },
  );

  it.each([-3, -2, 2, 3])('refuses the code %i steps from now', (stepsAway) => {
    expect(acceptedStep(RFC_SECRET, hotp(RFC_SECRET, NOW_STEP + stepsAway), NOW)).toBeNull();
  });

  it('accepts the vector code at its own moment', () => {
    expect(acceptedStep(RFC_SECRET, '005924', NOW)).toBe(NOW_STEP);
  });

  it.each([
    ['the 8-digit code', '89005924'],
    ['the code with a space before it', ' 005924'],
    ['the code with a line break after it', '005924\n'],
    ['the code in full-width digits', '００５９２４'],
    ['five digits', '05924'],
    ['an empty code', ''],
  ])('refuses %s', (_case, code) => {
    expect(acceptedStep(RFC_SECRET, code, NOW)).toBeNull();
  });

  it('refuses the right code under another secret', () => {
    const other = Buffer.from('09876543210987654321', 'ascii');
    expect(acceptedStep(other, '005924', NOW)).toBeNull();
  });

  it('makes a new 20-byte secret each time', () => {
    const secrets = Array.from({ length: 50 }, () => newTotpSecret());
    for (const secret of secrets) {
      expect(secret).toHaveLength(SECRET_BYTES);
      expect(base32Encode(secret)).toMatch(SECRET_BASE32_PATTERN);
    }
    expect(new Set(secrets.map((secret) => secret.toString('hex'))).size).toBe(secrets.length);
  });

  it('writes the otpauth URL that authenticator apps read, with the label URL-encoded', () => {
    expect(otpauthUrl('ada@example.test', 'JBSWY3DPEHPK3PXP')).toBe(
      'otpauth://totp/VisionSIS:ada%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=VisionSIS&algorithm=SHA1&digits=6&period=30',
    );
    expect(otpauthUrl('a+b?c#d@example.test', 'MZXW6')).toBe(
      'otpauth://totp/VisionSIS:a%2Bb%3Fc%23d%40example.test?secret=MZXW6&issuer=VisionSIS&algorithm=SHA1&digits=6&period=30',
    );
  });
});

describe('base32', () => {
  it.each(BASE32_VECTORS)('writes %j as %j', (text, encoded) => {
    expect(base32Encode(Buffer.from(text, 'ascii'))).toBe(encoded);
  });

  it.each(BASE32_VECTORS)('reads back %j from %j', (text, encoded) => {
    expect(base32Decode(encoded).toString('ascii')).toBe(text);
  });

  it('reads back every byte value', () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, value) => value));
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it.each([
    ['padding', 'MY======'],
    ['lower case', 'my'],
    ['a letter outside the alphabet', 'M1'],
    ['a space', 'MZXW 6'],
    ['one character, which holds no whole byte', 'M'],
    ['three characters, a length base32 never has', 'MZX'],
    ['six characters, a length base32 never has', 'MZXW6Y'],
    ['bits left over that are not zero', 'MZ'],
  ])('refuses %s', (_case, text) => {
    expect(() => base32Decode(text)).toThrow('Not canonical base32');
  });
});
