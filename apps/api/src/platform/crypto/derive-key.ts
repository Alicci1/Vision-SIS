import { hkdfSync } from 'node:crypto';

/** Every key VisionSIS encrypts, wraps or signs with is 256 bits. */
export const KEY_BYTES = 32;
// With no salt, HKDF extracts with a block of zeros (RFC 5869, section 2.2). The parent keys are random, so a salt
// adds nothing.
const NO_SALT = Buffer.alloc(0);

/**
 * A key for one purpose, derived from a parent key with HKDF-SHA-256 and that purpose's own info string. Keys derived
 * with different info strings are unrelated, so no key is ever used for two things.
 */
export function deriveKey(parent: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', parent, NO_SALT, info, KEY_BYTES));
}
