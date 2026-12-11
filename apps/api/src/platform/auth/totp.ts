import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Time-based one-time codes as authenticator apps make them (RFC 6238): HOTP (RFC 4226) with HMAC-SHA-1 and 6 digits,
// over 30-second time steps counted from the Unix epoch. These are the values every common authenticator app uses
// when the otpauth URL names them.
const HMAC_ALGORITHM = 'sha1';
const OTPAUTH_ALGORITHM = 'SHA1';
const DIGITS = 6;
const STEP_SECONDS = 30;
const MS_PER_SECOND = 1000;
const STEP_MS = STEP_SECONDS * MS_PER_SECOND;
const CODE_MODULUS = 10 ** DIGITS;
const CODE_PATTERN = /^\d{6}$/;
// One step of clock drift either side of now is accepted.
const DRIFT_STEPS = 1;
// The counter is an 8-byte big-endian number (RFC 4226 section 5.2).
const COUNTER_BYTES = 8;
// Dynamic truncation (RFC 4226 section 5.3): the low four bits of the last byte give the offset of four bytes, read
// without their top bit.
const OFFSET_MASK = 0x0f;
const WITHOUT_TOP_BIT = 0x7fffffff;
const ISSUER = 'VisionSIS';

/** How many random bytes a secret has: 160 bits, the length RFC 4226 recommends. */
export const TOTP_SECRET_BYTES = 20;

/** A new random secret. */
export function newTotpSecret(): Buffer {
  return randomBytes(TOTP_SECRET_BYTES);
}

/** The time step a moment falls in: whole 30-second periods since the Unix epoch. */
export function totpStep(at: Date): number {
  return Math.floor(at.getTime() / STEP_MS);
}

/** The 6-digit HOTP code (RFC 4226, HMAC-SHA-1) of the secret for a counter, here a time step. */
export function hotp(secret: Buffer, counter: number): string {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new Error('A HOTP counter is a whole number from 0');
  }
  const counterBytes = Buffer.alloc(COUNTER_BYTES);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(HMAC_ALGORITHM, secret).update(counterBytes).digest();
  const offset = mac.readUInt8(mac.length - 1) & OFFSET_MASK;
  const binary = mac.readUInt32BE(offset) & WITHOUT_TOP_BIT;
  return String(binary % CODE_MODULUS).padStart(DIGITS, '0');
}

/**
 * The time step whose code the given code is, among now's step and one step either side; null when it is none of them
 * or is not six digits. Every step is compared, each in constant time, so the time taken does not tell which matched.
 * Should two match, the later step is returned, so that neither code can be accepted again.
 */
export function acceptedStep(secret: Buffer, code: string, now: Date): number | null {
  if (!CODE_PATTERN.test(code)) {
    return null;
  }
  const given = Buffer.from(code);
  const current = totpStep(now);
  let accepted: number | null = null;
  for (let step = current - DRIFT_STEPS; step <= current + DRIFT_STEPS; step += 1) {
    if (step >= 0 && timingSafeEqual(Buffer.from(hotp(secret, step)), given)) {
      accepted = step;
    }
  }
  return accepted;
}

/**
 * The otpauth URL that authenticator apps read, usually from a QR code: issuer VisionSIS, the account's email as the
 * label's account name, and the code's parameters. The label is URL-encoded.
 */
export function otpauthUrl(accountEmail: string, secretBase32: string): string {
  const issuer = encodeURIComponent(ISSUER);
  const label = `${issuer}:${encodeURIComponent(accountEmail)}`;
  const parameters = [
    `secret=${encodeURIComponent(secretBase32)}`,
    `issuer=${issuer}`,
    `algorithm=${OTPAUTH_ALGORITHM}`,
    `digits=${String(DIGITS)}`,
    `period=${String(STEP_SECONDS)}`,
  ];
  return `otpauth://totp/${label}?${parameters.join('&')}`;
}
