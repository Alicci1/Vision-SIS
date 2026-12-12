import type { InstitutionCipher } from '../crypto/institution-cipher';
import type { FieldDefinition } from './field-types';
import { cleanValues } from './value-rules';

/** The stored values of a record, and what a write of custom values sends. */
export type CustomValues = Readonly<Record<string, unknown>>;

/** What encrypts the values of sensitive fields: the institution's cipher, resolved before the write's transaction. */
export type ValueCipher = Pick<InstitutionCipher, 'encrypt'>;

/** A definition as a write of values needs it: whether it is still live too. */
export interface WrittenDefinition extends FieldDefinition {
  readonly archived: boolean;
}

/** One write of custom values onto a record. */
export interface ValueWrite {
  /** Every definition of the record's entity type at its institution, archived ones too. */
  readonly definitions: readonly WrittenDefinition[];
  /** What the record holds now: nothing for a new record. */
  readonly stored: CustomValues;
  /** What the client sent. A key left out stays as it is, and null clears the value. */
  readonly sent: CustomValues;
  /** The institution's cipher, or null when nothing sent can need one (see needsCipher). */
  readonly cipher: ValueCipher | null;
  /** Put in front of each refused key. */
  readonly pathPrefix: string;
}

/** The plaintext of a sensitive value is padded to a multiple of this many bytes before it is encrypted. */
export const PADDING_BLOCK_BYTES = 32;
const PADDING = ' ';

/**
 * Whether storing the values sent needs the cipher: a value that is not null is sent for a sensitive field, or for a key
 * with no definition yet. Such a key is refused as unknown_field, unless its field is made meanwhile, and that field may
 * be sensitive. A key known not to be sensitive never becomes so: sensitive never changes and keys are never reused.
 */
export function needsCipher(
  definitions: readonly WrittenDefinition[],
  sent: CustomValues,
): boolean {
  const plainKeys = new Set(
    definitions.filter((definition) => !definition.sensitive).map((definition) => definition.key),
  );
  return Object.entries(sent).some(
    ([key, value]) => value !== null && value !== undefined && !plainKeys.has(key),
  );
}

/**
 * The plaintext a sensitive value is stored as: the canonical JSON of the cleaned value, so a number, a boolean or a list
 * comes back as it was, followed by spaces up to a multiple of PADDING_BLOCK_BYTES, so the length of the ciphertext does
 * not tell true from false or one short option from another. JSON never ends in a space, and a JSON parser skips
 * trailing spaces, so the padding comes off cleanly.
 */
function paddedJson(value: unknown): string {
  const json = JSON.stringify(value);
  const remainder = Buffer.byteLength(json, 'utf8') % PADDING_BLOCK_BYTES;
  return remainder === 0 ? json : json + PADDING.repeat(PADDING_BLOCK_BYTES - remainder);
}

function encrypted(
  cleaned: Readonly<Record<string, unknown>>,
  sensitiveKeys: ReadonlySet<string>,
  cipher: ValueCipher | null,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(cleaned).map(([key, value]) => {
      if (!sensitiveKeys.has(key)) {
        return [key, value];
      }
      if (cipher === null) {
        throw new Error('A sensitive custom value was sent without the cipher to encrypt it');
      }
      return [key, cipher.encrypt(paddedJson(value))];
    }),
  );
}

/**
 * True when two sets of stored values are the same, whatever the order of their keys, so a write that changes nothing
 * can be left out. A sensitive value written again is never the same: each encryption has a new nonce.
 */
export function sameValues(first: CustomValues, second: CustomValues): boolean {
  const firstKeys = Object.keys(first);
  return (
    firstKeys.length === Object.keys(second).length &&
    firstKeys.every(
      (key) =>
        Object.hasOwn(second, key) && JSON.stringify(first[key]) === JSON.stringify(second[key]),
    )
  );
}

/**
 * The custom values a record holds after a write. The values sent are overlaid on the stored values of live fields and
 * all are checked against the live definitions, so a stored value that is no longer valid (a removed option, a field
 * made required) is refused with the write that follows. Then the value of each sensitive field is encrypted with the
 * cipher. Kept as stored and not checked: the values of fields that are no longer live, and the ciphertext of a
 * sensitive field that was not sent, which nothing decrypts (it counts as the value of a required field). Throws
 * ValidationError, before anything is encrypted, when a value is refused.
 */
export function valuesToStore(write: ValueWrite): Record<string, unknown> {
  const live = write.definitions.filter((definition) => !definition.archived);
  const liveKeys = new Set(live.map((definition) => definition.key));
  const sensitiveKeys = new Set(
    live.filter((definition) => definition.sensitive).map((definition) => definition.key),
  );
  const sentKeys = new Set(Object.keys(write.sent));
  const stored = Object.entries(write.stored);
  const isKept = (key: string): boolean =>
    !liveKeys.has(key) || (sensitiveKeys.has(key) && !sentKeys.has(key));
  const kept = stored.filter(([key]) => isKept(key));
  const keptKeys = new Set(kept.map(([key]) => key));
  const candidate = Object.fromEntries([
    ...stored.filter(([key]) => !isKept(key)),
    ...Object.entries(write.sent),
  ]);
  // A live field whose ciphertext is kept has a value, which cannot be checked without decrypting it.
  const checked = live.filter((definition) => !keptKeys.has(definition.key));
  const cleaned = cleanValues(checked, candidate, write.pathPrefix);
  return { ...Object.fromEntries(kept), ...encrypted(cleaned, sensitiveKeys, write.cipher) };
}
