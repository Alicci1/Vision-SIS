import type { InstitutionId } from '../ids';
import { blindIndexOf } from './blind-index';
import { deriveKey } from './derive-key';
import { openValue, sealValue } from './sealed-value';

// One HKDF info string per purpose: the data key itself never encrypts or signs anything.
const INSTITUTION_VALUE_INFO = 'visionsis/v1/institution-value';
const BLIND_INDEX_INFO = 'visionsis/v1/blind-index';

/** The context that binds a value to its institution, so it does not decrypt for another one. */
function institutionContext(institutionId: InstitutionId): string {
  // Lowercase: the database compares ids without regard to case, so the binding does too.
  return `institution:${institutionId.toLowerCase()}`;
}

/**
 * One institution's keys, resolved once by Crypto.forWriting or Crypto.forReading. It encrypts, decrypts and makes
 * blind indexes with no database work, so it is the way to use encryption inside a transaction: resolve it before
 * opening the transaction, then use it inside. It holds no more than the keys for this one institution, and printing
 * it shows nothing.
 */
export class InstitutionCipher {
  readonly #valueKey: Buffer;
  readonly #blindIndexKey: Buffer;
  readonly #context: string;

  /** Made by Crypto from the institution's unwrapped data key. */
  constructor(institutionId: InstitutionId, dataKey: Buffer) {
    this.#valueKey = deriveKey(dataKey, INSTITUTION_VALUE_INFO);
    this.#blindIndexKey = deriveKey(dataKey, BLIND_INDEX_INFO);
    this.#context = institutionContext(institutionId);
  }

  /**
   * Encrypts a value of the institution with a new random nonce, so equal values never look alike. Throws
   * CryptoInputError (ill_formed) for text that is not well-formed Unicode.
   */
  encrypt(plaintext: string): string {
    return sealValue(this.#valueKey, plaintext, this.#context);
  }

  /** Decrypts a value of the institution. Throws DecryptionError when it is malformed, changed or another's. */
  decrypt(ciphertext: string): string {
    return openValue(this.#valueKey, ciphertext, this.#context);
  }

  /**
   * The keyed hash stored beside an encrypted identifier, for exact-match search and duplicate detection within the
   * institution: HMAC-SHA-256 of the normalised value (see blind-index.ts) in hex. Throws CryptoInputError when the
   * value is not well-formed text or is blank once normalised.
   */
  blindIndex(value: string): string {
    return blindIndexOf(this.#blindIndexKey, value);
  }
}
