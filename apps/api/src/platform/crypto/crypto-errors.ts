import type { InstitutionId } from '../ids';

/** Why a value could not be decrypted. */
export const DECRYPTION_FAILURES = ['malformed', 'unsupported_version', 'not_authentic'] as const;
export type DecryptionFailure = (typeof DECRYPTION_FAILURES)[number];

/**
 * A value that could not be decrypted: not in the format (malformed), in a format version this code does not read
 * (unsupported_version), or not authentic: changed, or sealed under another key or for another institution. The
 * message names only the reason, never the value, its plaintext or a key, so the error is safe to log.
 */
export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';

  constructor(readonly reason: DecryptionFailure) {
    super(`Decryption failed: ${reason}`);
  }
}

/**
 * Why an institution's data key could not be used: it has none (missing, which reading never repairs, so a lost key
 * is not silently replaced), its stored version is not one this code reads (unsupported_version), or it does not
 * unwrap (not_authentic: the master key is not the one it was wrapped with, or the stored key was changed or belongs
 * to another institution).
 */
export const INSTITUTION_KEY_FAILURES = [
  'missing',
  'unsupported_version',
  'not_authentic',
] as const;
export type InstitutionKeyFailure = (typeof INSTITUTION_KEY_FAILURES)[number];

/**
 * An institution's data key that could not be used. A fault of the configuration or the stored keys, not of the value
 * at hand. The message names the institution and the reason only, never a key.
 */
export class InstitutionKeyError extends Error {
  override readonly name = 'InstitutionKeyError';

  constructor(
    readonly institutionId: InstitutionId,
    readonly reason: InstitutionKeyFailure,
  ) {
    super(`The data key of institution ${institutionId} cannot be used: ${reason}`);
  }
}

/**
 * Why a value was refused before it was sealed or indexed: it is not well-formed Unicode (ill_formed: a lone surrogate
 * would be changed silently into U+FFFD), or it is an identifier with nothing left after normalisation (empty: every
 * blank identifier would share one blind index).
 */
export const CRYPTO_INPUT_FAILURES = ['ill_formed', 'empty'] as const;
export type CryptoInputFailure = (typeof CRYPTO_INPUT_FAILURES)[number];

/** A value refused before it was sealed or indexed. The message names only the reason, never the value. */
export class CryptoInputError extends Error {
  override readonly name = 'CryptoInputError';

  constructor(readonly reason: CryptoInputFailure) {
    super(`Value refused: ${reason}`);
  }
}
