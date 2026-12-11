import { deriveKey, KEY_BYTES } from './derive-key';

/** The master key's length: VISIONSIS_MASTER_KEY is base64 of exactly this many bytes. */
export const MASTER_KEY_BYTES = KEY_BYTES;

/**
 * The master key, read from VISIONSIS_MASTER_KEY. Its bytes never leave this object: code gets only keys derived from
 * it, one per purpose, and printing or serialising it shows nothing.
 */
export class MasterKey {
  // A private field, not a private property: util.inspect and JSON.stringify do not show it.
  readonly #bytes: Buffer;

  private constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  /**
   * The key from its text: standard base64 with padding, of exactly 32 bytes, as `openssl rand -base64 32` prints
   * it. Null for anything else.
   */
  static fromBase64(text: string): MasterKey | null {
    const bytes = Buffer.from(text, 'base64');
    // Decoding skips what is not base64 and accepts base64url, so only text that encodes back to itself is taken.
    if (bytes.length !== MASTER_KEY_BYTES || bytes.toString('base64') !== text) {
      return null;
    }
    return new MasterKey(bytes);
  }

  /** A key for one purpose, derived with HKDF-SHA-256. The master key itself never encrypts anything. */
  deriveKey(info: string): Buffer {
    return deriveKey(this.#bytes, info);
  }
}
