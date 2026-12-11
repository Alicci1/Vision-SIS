import { randomBytes } from 'node:crypto';
import { MASTER_KEY_BYTES, MasterKey } from '../../src/platform/crypto/master-key';

/**
 * A new random master key as VISIONSIS_MASTER_KEY holds it: base64 of 32 bytes. Tests never share a fixed key, and no
 * real key is ever in the repository.
 */
export function randomMasterKeyText(): string {
  return randomBytes(MASTER_KEY_BYTES).toString('base64');
}

/** The master key in the text given. Fails the test when it is not one. */
export function masterKeyFrom(text: string): MasterKey {
  const key = MasterKey.fromBase64(text);
  if (key === null) {
    throw new Error('Expected base64 of a 32-byte master key');
  }
  return key;
}

/** A new random master key. */
export function randomMasterKey(): MasterKey {
  return masterKeyFrom(randomMasterKeyText());
}
