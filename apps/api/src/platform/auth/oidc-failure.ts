// The library's error codes, and the connector's own, are fixed identifiers such as OAUTH_JWT_CLAIM_COMPARISON_FAILED.
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * What is logged about a provider or protocol failure: the error's class and, when it has one, its code if that is a
 * fixed identifier. Never its message or cause, which can hold the ID token's claims, the expected nonce or the
 * provider's answer, nor a code that is anything but an identifier.
 */
export function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error;
  }
  const code: unknown = 'code' in error ? error.code : undefined;
  const known = typeof code === 'string' && ERROR_CODE.test(code);
  return known ? `${error.constructor.name} (${code})` : error.constructor.name;
}
