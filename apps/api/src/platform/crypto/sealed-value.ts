import { NONCE_BYTES, openBytes, sealBytes, TAG_BYTES } from './aes-gcm';
import { DecryptionError } from './crypto-errors';
import { requireWellFormed } from './well-formed-text';

// A sealed value as text: v1.<base64url nonce>.<base64url encrypted text and tag>.
const FORMAT_VERSION = 'v1';
const SEPARATOR = '.';
const PART_COUNT = 3;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The additional data a value is sealed with: the format version and the caller's context, such as its institution. */
function additionalData(context: string): Buffer {
  return Buffer.from(`${FORMAT_VERSION}:${context}`, 'utf8');
}

/** Bytes from base64url, or null when the text is not base64url exactly as it would be written. */
function decodeBase64Url(text: string): Buffer | null {
  if (!BASE64URL.test(text)) {
    return null;
  }
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
}

/**
 * Seals a value with AES-256-GCM under the key, bound to the context (for example the institution it belongs to).
 * Returns text: v1, the nonce and the encrypted text with its tag, joined by dots. Throws CryptoInputError
 * (ill_formed) for text that is not well-formed Unicode, which would not decrypt to itself.
 */
export function sealValue(key: Buffer, plaintext: string, context: string): string {
  requireWellFormed(plaintext);
  const sealed = sealBytes(key, Buffer.from(plaintext, 'utf8'), additionalData(context));
  return [
    FORMAT_VERSION,
    sealed.subarray(0, NONCE_BYTES).toString('base64url'),
    sealed.subarray(NONCE_BYTES).toString('base64url'),
  ].join(SEPARATOR);
}

/**
 * The sealed bytes a value holds, checked against the format without any key. Throws DecryptionError: malformed when
 * it is not three parts, or its parts are not base64url of a 12-byte nonce and at least a tag; unsupported_version
 * when it is not v1.
 */
export function parseSealedValue(text: string): Buffer {
  const parts = text.split(SEPARATOR);
  const [version, nonceText, bodyText] = parts;
  if (
    parts.length !== PART_COUNT ||
    version === undefined ||
    nonceText === undefined ||
    bodyText === undefined
  ) {
    throw new DecryptionError('malformed');
  }
  if (version !== FORMAT_VERSION) {
    throw new DecryptionError('unsupported_version');
  }
  const nonce = decodeBase64Url(nonceText);
  const body = decodeBase64Url(bodyText);
  if (nonce?.length !== NONCE_BYTES || body === null || body.length < TAG_BYTES) {
    throw new DecryptionError('malformed');
  }
  return Buffer.concat([nonce, body]);
}

/**
 * The plaintext of bytes parseSealedValue returned. Throws DecryptionError (not_authentic) when they were changed, or
 * sealed under another key or for another context.
 */
function openSealedValue(key: Buffer, sealed: Buffer, context: string): string {
  const plaintext = openBytes(key, sealed, additionalData(context));
  if (plaintext === null) {
    throw new DecryptionError('not_authentic');
  }
  return plaintext.toString('utf8');
}

/** The plaintext of a value sealValue made, for the same key and context. Throws DecryptionError otherwise. */
export function openValue(key: Buffer, text: string, context: string): string {
  return openSealedValue(key, parseSealedValue(text), context);
}
