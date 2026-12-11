/**
 * How a session was signed in: with the account's own password, or through the school's OpenID Connect provider.
 * The values of platform.session.auth_method, which a check constraint keeps to these.
 */
export const AUTH_METHODS = ['password', 'oidc'] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

function isAuthMethod(value: string): value is AuthMethod {
  return AUTH_METHODS.some((method) => method === value);
}

/** The auth method a session row holds. Throws for any other value, which the database does not allow. */
export function parseAuthMethod(value: string): AuthMethod {
  if (!isAuthMethod(value)) {
    throw new Error('Unknown session auth method');
  }
  return value;
}
