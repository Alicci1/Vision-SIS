// What a single sign-on failure log line says about the error: its class and its fixed code, never its message, its
// cause, or a code that is anything but an identifier.
import { describe, expect, it } from 'vitest';
import { OidcCheckFailed } from '../src/platform/auth/oidc-claims';
import { describeFailure } from '../src/platform/auth/oidc-failure';

/** An error such as the library throws, with a code, a message and a cause holding values that must not be logged. */
class CodedError extends Error {
  constructor(readonly code: unknown) {
    super('unexpected nonce n-0123456789', { cause: { expected: 'n-0123456789' } });
  }
}

describe('describeFailure', () => {
  it('gives the class and the fixed code', () => {
    expect(describeFailure(new CodedError('OAUTH_JWT_CLAIM_COMPARISON_FAILED'))).toBe(
      'CodedError (OAUTH_JWT_CLAIM_COMPARISON_FAILED)',
    );
    expect(describeFailure(new OidcCheckFailed('OIDC_ID_TOKEN_TOO_OLD'))).toBe(
      'OidcCheckFailed (OIDC_ID_TOKEN_TOO_OLD)',
    );
  });

  it.each<[string, unknown]>([
    ['no code', undefined],
    ['a code that is not text', 42],
    ['a code holding a value', 'nonce=n-0123456789'],
    ['a code in lower case', 'oauth_failed'],
    ['a code too long to be an identifier', `A${'B'.repeat(64)}`],
  ])('gives the class alone for %s', (_case, code) => {
    expect(describeFailure(new CodedError(code))).toBe('CodedError');
  });

  it('gives the type of something thrown that is not an error', () => {
    expect(describeFailure('n-0123456789')).toBe('string');
  });
});
