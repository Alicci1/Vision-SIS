import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
// 32 bytes in base64url, without padding.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A new session token: 256 random bits in base64url. It goes in the cookie and nowhere else. */
export function newSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** True when value has the form of a session token. */
export function isSessionToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/**
 * What the database stores for a token: its SHA-256. The token is random, so no salt or slow hash is needed, and
 * someone who reads the stored value (the audit log copies whole rows) cannot turn it back into a cookie.
 */
export function hashSessionToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}
