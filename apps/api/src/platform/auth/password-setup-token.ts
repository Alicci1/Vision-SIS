import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
const HOUR_MS = 60 * 60 * 1000;

/** How long a password setup token works after it is issued: 24 hours. */
export const PASSWORD_SETUP_LIFETIME_MS = 24 * HOUR_MS;

/** The path of the web app's password setup page. The token goes in the link's fragment. */
export const PASSWORD_SETUP_PAGE = '/set-password';

/** A new password setup token: 256 random bits in base64url. Shown once, in the setup link, and stored nowhere. */
export function newPasswordSetupToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/**
 * What the database stores for a setup token: its SHA-256. The token is random, so no salt or slow hash is needed, and
 * the stored value cannot be turned back into a working link.
 */
export function hashPasswordSetupToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * The one-time link for the school's address. The token is in the fragment, which a browser never sends to a server,
 * so no server or proxy log ever holds it: the page reads it and posts it to /auth/password-setup.
 */
export function passwordSetupLink(host: string, token: string): string {
  return `https://${host}${PASSWORD_SETUP_PAGE}#token=${token}`;
}
