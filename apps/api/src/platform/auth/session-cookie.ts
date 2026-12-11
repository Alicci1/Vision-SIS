import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseCookie, stringifySetCookie, type SetCookie } from 'cookie';
import { isSessionToken } from './session-token';

// The __Host- prefix makes the browser keep the cookie only when it is Secure, has Path=/ and has no Domain. School
// addresses are siblings under one parent domain, so a cookie another host sets for that parent domain can never
// carry this name and stand in for a school's own.
const SESSION_COOKIE = '__Host-vsid';
const SET_COOKIE = 'Set-Cookie';
const MILLISECONDS_PER_SECOND = 1000;

/** How long a session lasts, in the cookie and in the database. */
export const SESSION_LIFETIME_MS = 12 * 60 * 60 * MILLISECONDS_PER_SECOND;

// No Domain attribute, so the browser returns the cookie to the one host that set it: one school's address.
// Never readable by scripts, sent over HTTPS only, and not sent with cross-site posts. The prefix requires the first
// three.
const COOKIE_ATTRIBUTES = {
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
} as const satisfies Omit<SetCookie, 'name' | 'value'>;

/** The session token the request's cookie carries, or null when it has none or one of the wrong form. */
export function readSessionToken(req: IncomingMessage): string | null {
  const token = parseCookie(req.headers.cookie ?? '')[SESSION_COOKIE];
  return token !== undefined && isSessionToken(token) ? token : null;
}

/** Sets the session cookie for the 12 hours the session lasts. */
export function setSessionCookie(res: ServerResponse, token: string): void {
  res.appendHeader(
    SET_COOKIE,
    stringifySetCookie({
      name: SESSION_COOKIE,
      value: token,
      maxAge: SESSION_LIFETIME_MS / MILLISECONDS_PER_SECOND,
      ...COOKIE_ATTRIBUTES,
    }),
  );
}

/** Tells the browser to drop the session cookie. */
export function clearSessionCookie(res: ServerResponse): void {
  res.appendHeader(
    SET_COOKIE,
    stringifySetCookie({ name: SESSION_COOKIE, value: '', maxAge: 0, ...COOKIE_ATTRIBUTES }),
  );
}
