import { z } from 'zod';

const MS_PER_SECOND = 1000;
// How far ahead of the app's clock an ID token may say it was issued: the provider's clock may run a little fast.
const MAX_ISSUED_AHEAD_MS = 5 * 60 * MS_PER_SECOND;
// How old an ID token may be. It is issued at the token request, moments before it is checked.
const MAX_AGE_MS = 10 * 60 * MS_PER_SECOND;

/** The checks of the connector's own that can fail, beside openid-client's. Each is a fixed code, safe to log. */
export const OIDC_CHECKS = [
  'OIDC_ISSUER_MISMATCH',
  'OIDC_ID_TOKEN_CLAIMS_MALFORMED',
  'OIDC_ID_TOKEN_ISSUER_MISMATCH',
  'OIDC_ID_TOKEN_ISSUED_IN_FUTURE',
  'OIDC_ID_TOKEN_TOO_OLD',
  'OIDC_ID_TOKEN_OTHER_AUTHORIZED_PARTY',
] as const;
export type OidcCheck = (typeof OIDC_CHECKS)[number];

/** A check of the connector's own failed. It carries its code and nothing from the provider's answer. */
export class OidcCheckFailed extends Error {
  constructor(readonly code: OidcCheck) {
    super(`Single sign-on check failed: ${code}`);
    this.name = 'OidcCheckFailed';
  }
}

// The claims checked here. openid-client has already checked their presence and types, but they are read again.
const checkedClaimsSchema = z.object({
  iss: z.string(),
  iat: z.number(),
  azp: z.string().optional(),
});

// What the ID token must say before its email is trusted: an email the provider itself has confirmed.
const verifiedEmailSchema = z.object({ email: z.string().min(1), email_verified: z.literal(true) });

/** What the ID token must match: the school's stored issuer and client, at the app's time. */
export interface ExpectedIdToken {
  readonly issuer: string;
  readonly clientId: string;
  readonly now: Date;
}

/**
 * What is wrong with ID token claims openid-client has accepted, or null. Its iss must be the stored issuer exactly,
 * with no tolerance for a multi-tenant or templated issuer. It must not be issued more than five minutes ahead of the
 * app's clock nor more than ten minutes before it. An azp, when present, must be this client, even with one audience.
 */
export function idTokenProblem(claims: unknown, expected: ExpectedIdToken): OidcCheck | null {
  const parsed = checkedClaimsSchema.safeParse(claims);
  if (!parsed.success) {
    return 'OIDC_ID_TOKEN_CLAIMS_MALFORMED';
  }
  const { iss, iat, azp } = parsed.data;
  const issuedAt = iat * MS_PER_SECOND;
  const now = expected.now.getTime();
  if (iss !== expected.issuer) {
    return 'OIDC_ID_TOKEN_ISSUER_MISMATCH';
  }
  if (issuedAt > now + MAX_ISSUED_AHEAD_MS) {
    return 'OIDC_ID_TOKEN_ISSUED_IN_FUTURE';
  }
  if (issuedAt < now - MAX_AGE_MS) {
    return 'OIDC_ID_TOKEN_TOO_OLD';
  }
  if (azp !== undefined && azp !== expected.clientId) {
    return 'OIDC_ID_TOKEN_OTHER_AUTHORIZED_PARTY';
  }
  return null;
}

/** The email in the ID token's claims if the provider says it has verified it. Null otherwise. */
export function verifiedEmail(claims: unknown): string | null {
  const parsed = verifiedEmailSchema.safeParse(claims);
  return parsed.success ? parsed.data.email : null;
}
