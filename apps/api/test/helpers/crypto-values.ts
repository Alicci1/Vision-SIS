import { inspect } from 'node:util';
import { expect } from 'vitest';
import {
  CryptoInputError,
  DecryptionError,
  InstitutionKeyError,
  type CryptoInputFailure,
  type DecryptionFailure,
  type InstitutionKeyFailure,
} from '../../src/platform/crypto/crypto-errors';
import { GOVERNMENT_ID } from './crypto';

/** v1, a 12-byte nonce, then the encrypted text and a 16-byte tag, both in base64url. */
export const CIPHERTEXT_FORMAT = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;
export const TAG_BYTES = 16;
// Shorter text could turn up in a stack trace by chance, so only longer parts are searched for.
const SEARCHABLE_LENGTH = 16;

export interface ValueParts {
  readonly version: string;
  readonly nonce: Buffer;
  readonly body: Buffer;
}

/** The three parts of a value as the tests take it apart. Fails the test when it is not in three parts. */
export function partsOf(ciphertext: string): ValueParts {
  const [version, nonce, body, ...rest] = ciphertext.split('.');
  if (version === undefined || nonce === undefined || body === undefined || rest.length > 0) {
    throw new Error('Expected a value in three parts');
  }
  return {
    version,
    nonce: Buffer.from(nonce, 'base64url'),
    body: Buffer.from(body, 'base64url'),
  };
}

/** The nonce, then the encrypted text and tag: the bytes AES-GCM opens. */
export function sealedBytesOf(ciphertext: string): Buffer {
  const { nonce, body } = partsOf(ciphertext);
  return Buffer.concat([nonce, body]);
}

export function assemble(parts: ValueParts): string {
  return [parts.version, parts.nonce.toString('base64url'), parts.body.toString('base64url')].join(
    '.',
  );
}

export function flipBit(bytes: Buffer, index: number): Buffer {
  const copy = Buffer.from(bytes);
  copy.writeUInt8(copy.readUInt8(index) ^ 1, index);
  return copy;
}

/** Every text whose appearance in an error would leak a value, a key or a ciphertext. */
export function secretsIn(...texts: string[]): string[] {
  return texts
    .flatMap((text) => [text, ...text.split('.')])
    .filter((text) => text.length >= SEARCHABLE_LENGTH);
}

/** The error, however it is printed, shows none of the secrets, nor the invented government id. */
export function expectNothingShown(error: unknown, secrets: readonly string[]): void {
  const shown = `${inspect(error, { depth: null, showHidden: true })}\n${String(error)}`;
  for (const secret of [GOVERNMENT_ID, ...secrets]) {
    expect(shown).not.toContain(secret);
  }
}

/** The error is a DecryptionError for the reason given, and shows none of the secrets. */
export function expectRefused(
  error: unknown,
  reason: DecryptionFailure,
  secrets: readonly string[],
): void {
  expect(error).toBeInstanceOf(DecryptionError);
  expect(error).toMatchObject({ name: 'DecryptionError', reason });
  expectNothingShown(error, secrets);
}

/** The error is an InstitutionKeyError for the reason given, and shows none of the secrets. */
export function expectKeyRefused(
  error: unknown,
  reason: InstitutionKeyFailure,
  secrets: readonly string[],
): void {
  expect(error).toBeInstanceOf(InstitutionKeyError);
  expect(error).toMatchObject({ name: 'InstitutionKeyError', reason });
  expectNothingShown(error, secrets);
}

/** The error is a CryptoInputError for the reason given, and shows none of the secrets. */
export function expectInputRefused(
  error: unknown,
  reason: CryptoInputFailure,
  secrets: readonly string[],
): void {
  expect(error).toBeInstanceOf(CryptoInputError);
  expect(error).toMatchObject({ name: 'CryptoInputError', reason });
  expectNothingShown(error, secrets);
}
