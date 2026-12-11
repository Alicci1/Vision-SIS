import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseCookie, stringifySetCookie, type SetCookie } from 'cookie';
import { z } from 'zod';
import { DecryptionError } from '../crypto/crypto-errors';
import type { Crypto } from '../crypto/crypto.service';
import { parseInstitutionId, type InstitutionId } from '../ids';

// The __Host- prefix makes the browser keep the cookie only when it is Secure, has Path=/ and has no Domain, so it goes
// back to the one school address that set it, like the session cookie.
const LOGIN_STATE_COOKIE = '__Host-vsoidc';
const SET_COOKIE = 'Set-Cookie';
const MILLISECONDS_PER_SECOND = 1000;
// Longer than any value the start makes, and short enough to bound what a forged cookie can make the callback parse.
const MAX_VALUE_LENGTH = 256;

/** How long a person has between the start and the callback: ten minutes. */
export const LOGIN_STATE_LIFETIME_MS = 10 * 60 * MILLISECONDS_PER_SECOND;

// Never readable by scripts, sent over HTTPS only. Lax, so the browser sends it on the provider's top-level redirect
// back to the callback, and on no cross-site post.
const COOKIE_ATTRIBUTES = {
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
} as const satisfies Omit<SetCookie, 'name' | 'value'>;

const loginStateSchema = z.strictObject({
  institutionId: z.uuid(),
  state: z.string().min(1).max(MAX_VALUE_LENGTH),
  nonce: z.string().min(1).max(MAX_VALUE_LENGTH),
  codeVerifier: z.string().min(1).max(MAX_VALUE_LENGTH),
  expiresAt: z.iso.datetime(),
});

/**
 * What a sign-in through the provider must find again at the callback: the school it started at, and the state, nonce
 * and PKCE verifier it sent. Kept in the browser, sealed, so the API holds no table of sign-ins in flight.
 */
export interface LoginState {
  readonly institutionId: InstitutionId;
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly expiresAt: Date;
}

/** Seals the login state with the global key, so the browser carries it without being able to read or change it. */
export function sealLoginState(crypto: Crypto, loginState: LoginState): string {
  return crypto.encryptGlobal(
    JSON.stringify({ ...loginState, expiresAt: loginState.expiresAt.toISOString() }),
  );
}

/** The login state a sealed cookie value holds. Null when it does not decrypt, or is not a login state. */
export function openLoginState(crypto: Crypto, sealed: string): LoginState | null {
  let text: string;
  try {
    text = crypto.decryptGlobal(sealed);
  } catch (error: unknown) {
    if (error instanceof DecryptionError) {
      return null;
    }
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  const parsed = loginStateSchema.safeParse(json);
  if (!parsed.success) {
    return null;
  }
  return {
    ...parsed.data,
    institutionId: parseInstitutionId(parsed.data.institutionId),
    expiresAt: new Date(parsed.data.expiresAt),
  };
}

/** The sealed login state the request's cookie carries, or null when it has none. */
export function readLoginStateCookie(req: IncomingMessage): string | null {
  return parseCookie(req.headers.cookie ?? '')[LOGIN_STATE_COOKIE] ?? null;
}

/** Sets the login-state cookie for the ten minutes a login state lasts. */
export function setLoginStateCookie(res: ServerResponse, sealed: string): void {
  res.appendHeader(
    SET_COOKIE,
    stringifySetCookie({
      name: LOGIN_STATE_COOKIE,
      value: sealed,
      maxAge: LOGIN_STATE_LIFETIME_MS / MILLISECONDS_PER_SECOND,
      ...COOKIE_ATTRIBUTES,
    }),
  );
}

/** Tells the browser to drop the login-state cookie. */
export function clearLoginStateCookie(res: ServerResponse): void {
  res.appendHeader(
    SET_COOKIE,
    stringifySetCookie({ name: LOGIN_STATE_COOKIE, value: '', maxAge: 0, ...COOKIE_ATTRIBUTES }),
  );
}
