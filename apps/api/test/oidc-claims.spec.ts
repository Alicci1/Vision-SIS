// The connector's own checks, beside openid-client's: which issuers may be used at all, what an ID token must say
// before its email is trusted, and the claims it checks after the library: the exact issuer, the issue time by the
// app's clock, and the authorized party.
import { describe, expect, it } from 'vitest';
import { idTokenProblem, verifiedEmail } from '../src/platform/auth/oidc-claims';
import { usableIssuer } from '../src/platform/auth/oidc-client';

const ISSUER = 'https://login.example.test/tenant-1/v2.0';
const CLIENT_ID = 'cci-client';
const NOW = new Date('2026-12-10T09:00:00.000Z');
const NOW_SECONDS = NOW.getTime() / 1000;
const EXPECTED = { issuer: ISSUER, clientId: CLIENT_ID, now: NOW };

/** Claims openid-client has accepted, with the given changes. */
function claims(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    sub: 'subject-1',
    aud: CLIENT_ID,
    exp: NOW_SECONDS + 300,
    iat: NOW_SECONDS,
    nonce: 'n',
    ...changes,
  };
}

describe('usableIssuer', () => {
  it.each([
    ['an https URL', 'https://idp.example.test', false],
    ['an https URL with a path', ISSUER, false],
    ['a plain-http URL when allowed', 'http://127.0.0.1:8080', true],
  ])('accepts %s', (_case, issuer, allowInsecure) => {
    expect(usableIssuer(issuer, allowInsecure)?.href).toBe(new URL(issuer).href);
  });

  it.each([
    ['a plain-http URL when not allowed', 'http://idp.example.test'],
    ['another scheme', 'ftp://idp.example.test'],
    ['text that is not a URL', 'idp.example.test'],
    ['a user name', 'https://someone@idp.example.test'],
    ['a user name and password', 'https://someone:secret@idp.example.test'],
    ['a query', 'https://idp.example.test/?tenant=1'],
    ['an empty query', 'https://idp.example.test/?'],
    ['a fragment', 'https://idp.example.test/#tenant'],
    ['an empty fragment', 'https://idp.example.test/#'],
    [
      'the address of a discovery document',
      'https://idp.example.test/.well-known/openid-configuration',
    ],
  ])('refuses %s', (_case, issuer) => {
    expect(usableIssuer(issuer, false)).toBeNull();
  });
});

describe('verifiedEmail', () => {
  it('gives the email the provider has verified', () => {
    expect(verifiedEmail(claims({ email: 'ada@example.test', email_verified: true }))).toBe(
      'ada@example.test',
    );
  });

  it.each<[string, unknown]>([
    ['email_verified is false', claims({ email: 'ada@example.test', email_verified: false })],
    ['email_verified is missing', claims({ email: 'ada@example.test' })],
    [
      'email_verified is the text "true"',
      claims({ email: 'ada@example.test', email_verified: 'true' }),
    ],
    ['email_verified is 1', claims({ email: 'ada@example.test', email_verified: 1 })],
    ['the email is missing', claims({ email_verified: true })],
    ['the email is empty', claims({ email: '', email_verified: true })],
    ['the email is a list', claims({ email: ['ada@example.test'], email_verified: true })],
    ['the claims are not an object', 'ada@example.test'],
  ])('gives null when %s', (_case, given) => {
    expect(verifiedEmail(given)).toBeNull();
  });
});

describe('idTokenProblem', () => {
  it.each<[string, Record<string, unknown>]>([
    ['claims as the provider should make them', {}],
    ['an iat exactly five minutes ahead of the clock', { iat: NOW_SECONDS + 300 }],
    ['an iat exactly ten minutes old', { iat: NOW_SECONDS - 600 }],
    ['an azp that is this client', { azp: CLIENT_ID }],
  ])('finds none in %s', (_case, changes) => {
    expect(idTokenProblem(claims(changes), EXPECTED)).toBeNull();
  });

  it.each<[string, unknown, string]>([
    [
      'an iss that differs by a trailing slash',
      claims({ iss: `${ISSUER}/` }),
      'OIDC_ID_TOKEN_ISSUER_MISMATCH',
    ],
    [
      'an iss of another tenant',
      claims({ iss: 'https://login.example.test/tenant-2/v2.0' }),
      'OIDC_ID_TOKEN_ISSUER_MISMATCH',
    ],
    [
      'an iat more than five minutes ahead',
      claims({ iat: NOW_SECONDS + 301 }),
      'OIDC_ID_TOKEN_ISSUED_IN_FUTURE',
    ],
    [
      'an iat more than ten minutes old',
      claims({ iat: NOW_SECONDS - 601 }),
      'OIDC_ID_TOKEN_TOO_OLD',
    ],
    [
      'an azp of another client',
      claims({ azp: 'other-client' }),
      'OIDC_ID_TOKEN_OTHER_AUTHORIZED_PARTY',
    ],
    ['an azp that is not text', claims({ azp: 1 }), 'OIDC_ID_TOKEN_CLAIMS_MALFORMED'],
    ['no iss', claims({ iss: undefined }), 'OIDC_ID_TOKEN_CLAIMS_MALFORMED'],
    ['no iat', claims({ iat: undefined }), 'OIDC_ID_TOKEN_CLAIMS_MALFORMED'],
    [
      'an iat that is not a number',
      claims({ iat: String(NOW_SECONDS) }),
      'OIDC_ID_TOKEN_CLAIMS_MALFORMED',
    ],
    ['claims that are not an object', null, 'OIDC_ID_TOKEN_CLAIMS_MALFORMED'],
  ])('finds %s', (_case, given, problem) => {
    expect(idTokenProblem(given, EXPECTED)).toBe(problem);
  });
});
