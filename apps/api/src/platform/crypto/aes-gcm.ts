import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
/** The nonce GCM is specified for: 96 bits, random for every seal. */
export const NONCE_BYTES = 12;
/** The full 128-bit tag. Shorter tags are refused. */
export const TAG_BYTES = 16;

/**
 * Seals bytes with AES-256-GCM under a 32-byte key, with a new random nonce. The additional data is authenticated but
 * not stored: opening needs the same. Returns the nonce, then the encrypted bytes, then the tag.
 */
export function sealBytes(key: Buffer, plaintext: Buffer, additionalData: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(additionalData);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]);
}

/**
 * The plaintext of bytes sealBytes made, or null when they are too short to hold a nonce and a tag, or are not
 * authentic for this key and additional data.
 */
export function openBytes(key: Buffer, sealed: Buffer, additionalData: Buffer): Buffer | null {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) {
    return null;
  }
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const encrypted = sealed.subarray(NONCE_BYTES, sealed.length - TAG_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(additionalData);
  decipher.setAuthTag(tag);
  const opened = decipher.update(encrypted);
  try {
    return Buffer.concat([opened, decipher.final()]);
  } catch {
    // final() throws only when the tag does not match. Nothing is released before it: the text above is dropped.
    return null;
  }
}
