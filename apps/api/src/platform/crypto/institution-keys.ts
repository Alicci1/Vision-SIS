import { randomBytes } from 'node:crypto';
import { systemActor } from '../actor';
import type { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import type { InstitutionId } from '../ids';
import { openBytes, sealBytes } from './aes-gcm';
import { InstitutionKeyError } from './crypto-errors';
import { KEY_BYTES } from './derive-key';

/** Who the audit log records as creating an institution's key. */
const CRYPTO_ACTOR = systemActor('crypto');
/** The only key version this code makes and reads. */
const KEY_VERSION = 1;

/** An institution's key as stored: wrapped, with its version. */
interface StoredKey {
  readonly wrapped_key: Buffer;
  readonly key_version: number;
}

/** The additional data a data key is wrapped with, so a wrapped key copied to another institution does not unwrap. */
function wrappingContext(institutionId: InstitutionId): Buffer {
  // Lowercase: the database compares ids without regard to case, so the binding does too.
  return Buffer.from(
    `institution-key:v${String(KEY_VERSION)}:${institutionId.toLowerCase()}`,
    'utf8',
  );
}

function cryptoContext(institutionId: InstitutionId): RequestContext {
  return { institutionId, accountId: null, actor: CRYPTO_ACTOR };
}

/** The institution's stored key, if it has one. */
async function storedKey(trx: Tx, institutionId: InstitutionId): Promise<StoredKey | undefined> {
  return trx
    .selectFrom('platform.institution_key')
    .select(['wrapped_key', 'key_version'])
    .where('institution_id', '=', institutionId)
    .executeTakeFirst();
}

/**
 * Each institution's data key: made on the institution's first use for writing, stored only wrapped, and read and
 * unwrapped again every time it is resolved. Nothing is cached in the process. Each method runs its own TenantDb
 * transaction, so it must not be called inside another one.
 */
export class InstitutionKeys {
  readonly #tenantDb: TenantDb;
  readonly #wrappingKey: Buffer;

  constructor(tenantDb: TenantDb, wrappingKey: Buffer) {
    this.#tenantDb = tenantDb;
    this.#wrappingKey = wrappingKey;
  }

  /**
   * The institution's data key. Never writes: throws InstitutionKeyError (missing) when the institution has none, so a
   * lost key is reported rather than replaced. Also throws it when the key does not unwrap or has another version.
   */
  async readKey(institutionId: InstitutionId): Promise<Buffer> {
    const stored = await this.#tenantDb.run(cryptoContext(institutionId), (trx) =>
      storedKey(trx, institutionId),
    );
    if (stored === undefined) {
      throw new InstitutionKeyError(institutionId, 'missing');
    }
    return this.unwrap(institutionId, stored);
  }

  /**
   * The institution's data key, made and stored first when it has none. Throws InstitutionKeyError when the stored key
   * does not unwrap or has another version.
   */
  async readOrCreateKey(institutionId: InstitutionId): Promise<Buffer> {
    const stored = await this.#tenantDb.run(
      cryptoContext(institutionId),
      async (trx) => (await storedKey(trx, institutionId)) ?? this.storeNewKey(trx, institutionId),
    );
    return this.unwrap(institutionId, stored);
  }

  private unwrap(institutionId: InstitutionId, stored: StoredKey): Buffer {
    if (stored.key_version !== KEY_VERSION) {
      throw new InstitutionKeyError(institutionId, 'unsupported_version');
    }
    const key = openBytes(this.#wrappingKey, stored.wrapped_key, wrappingContext(institutionId));
    if (key === null) {
      throw new InstitutionKeyError(institutionId, 'not_authentic');
    }
    return key;
  }

  /** Makes, wraps and stores a new data key, unless another use stored one first. Returns the key that is stored. */
  private async storeNewKey(trx: Tx, institutionId: InstitutionId): Promise<StoredKey> {
    const wrapped = sealBytes(
      this.#wrappingKey,
      randomBytes(KEY_BYTES),
      wrappingContext(institutionId),
    );
    // Uses that race all get here. The insert of every use but the first waits for the first to commit and then does
    // nothing; the select after it is a new statement, so under read committed it sees the key that was kept.
    await trx
      .insertInto('platform.institution_key')
      .values({ institution_id: institutionId, wrapped_key: wrapped })
      .onConflict((conflict) => conflict.column('institution_id').doNothing())
      .execute();
    const stored = await storedKey(trx, institutionId);
    if (stored === undefined) {
      throw new Error(`No data key was stored for institution ${institutionId}`);
    }
    return stored;
  }
}
