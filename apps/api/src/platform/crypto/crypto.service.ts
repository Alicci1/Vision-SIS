import type { TenantDb } from '../db/tenant-db';
import type { InstitutionId } from '../ids';
import { InstitutionCipher } from './institution-cipher';
import { InstitutionKeys } from './institution-keys';
import type { MasterKey } from './master-key';
import { openValue, parseSealedValue, sealValue } from './sealed-value';

// One HKDF info string per purpose, so no key is used for two things. The master key never encrypts or wraps anything
// itself: it is only ever used to derive these keys.
const WRAPPING_INFO = 'visionsis/v1/institution-key-wrapping';
const GLOBAL_VALUE_INFO = 'visionsis/v1/global-value';
// The context account-level values are bound to: they belong to no institution.
const GLOBAL_CONTEXT = 'global';

/**
 * Envelope encryption. An institution's values are sealed with AES-256-GCM under a key derived from the institution's
 * data key, with the institution bound to them. Account-level secrets are sealed under a key derived from the master
 * key. Blind indexes let an encrypted identifier be found by exact match. Every seal uses a new random nonce. Nothing
 * here logs, and no error it throws carries a plaintext, a key or a ciphertext.
 *
 * The rule for callers: resolve a cipher before opening a transaction, and never call forWriting, forReading, encrypt,
 * decrypt or blindIndex inside TenantDb.run or SystemDb.run. Each of them reads the institution's key in a transaction
 * of its own, on a pooled connection of its own. Called inside a caller's transaction it needs a second connection at
 * once, so enough callers together exhaust the pool; and on an institution's first use its key's insert can wait on a
 * lock the caller's transaction holds, which never ends. Resolve the cipher first with forWriting or forReading, then
 * use the cipher inside the transaction: it does no database work.
 */
export class Crypto {
  readonly #keys: InstitutionKeys;
  readonly #globalKey: Buffer;

  constructor(tenantDb: TenantDb, masterKey: MasterKey) {
    this.#keys = new InstitutionKeys(tenantDb, masterKey.deriveKey(WRAPPING_INFO));
    this.#globalKey = masterKey.deriveKey(GLOBAL_VALUE_INFO);
  }

  /**
   * The institution's cipher for writing: encrypting and blind indexes. Makes the institution's data key on its first
   * use. Opens its own transaction: call it before opening one, never inside TenantDb.run or SystemDb.run.
   */
  async forWriting(institutionId: InstitutionId): Promise<InstitutionCipher> {
    return new InstitutionCipher(institutionId, await this.#keys.readOrCreateKey(institutionId));
  }

  /**
   * The institution's cipher for reading. Never writes: throws InstitutionKeyError (missing) when the institution has
   * no data key, and InstitutionKeyError for a key that does not unwrap. Opens its own transaction: call it before
   * opening one, never inside TenantDb.run or SystemDb.run.
   */
  async forReading(institutionId: InstitutionId): Promise<InstitutionCipher> {
    return new InstitutionCipher(institutionId, await this.#keys.readKey(institutionId));
  }

  /**
   * Encrypts one value of the institution, through forWriting. Opens its own transaction: call it before opening one,
   * never inside TenantDb.run or SystemDb.run.
   */
  async encrypt(institutionId: InstitutionId, plaintext: string): Promise<string> {
    return (await this.forWriting(institutionId)).encrypt(plaintext);
  }

  /**
   * Decrypts one value of the institution, through forReading, so it never writes. Throws DecryptionError when the
   * value is malformed, changed or another institution's, and InstitutionKeyError when the institution's key is
   * missing or does not unwrap. Opens its own transaction: call it before opening one, never inside TenantDb.run or
   * SystemDb.run.
   */
  async decrypt(institutionId: InstitutionId, ciphertext: string): Promise<string> {
    // Checked first, so a malformed value is refused before any database work.
    parseSealedValue(ciphertext);
    return (await this.forReading(institutionId)).decrypt(ciphertext);
  }

  /**
   * The blind index of one identifier of the institution, through forWriting. Opens its own transaction: call it
   * before opening one, never inside TenantDb.run or SystemDb.run.
   */
  async blindIndex(institutionId: InstitutionId, value: string): Promise<string> {
    return (await this.forWriting(institutionId)).blindIndex(value);
  }

  /** Encrypts an account-level secret, which belongs to no institution. No database work. */
  encryptGlobal(plaintext: string): string {
    return sealValue(this.#globalKey, plaintext, GLOBAL_CONTEXT);
  }

  /** Decrypts an account-level secret. Throws DecryptionError when it is malformed, changed or not a global value. */
  decryptGlobal(ciphertext: string): string {
    return openValue(this.#globalKey, ciphertext, GLOBAL_CONTEXT);
  }
}
