/** The fewest characters a password may have, counted as Unicode code points. */
export const MIN_PASSWORD_LENGTH = 12;
/** The most characters a password may have, counted as Unicode code points. */
export const MAX_PASSWORD_LENGTH = 128;

/** Why a password is refused. */
export const PASSWORD_POLICY_FAILURES = [
  'too_short',
  'too_long',
  'blank',
  'same_as_email',
] as const;
export type PasswordPolicyFailure = (typeof PASSWORD_POLICY_FAILURES)[number];

/** What a person is told about each refusal. */
export const PASSWORD_POLICY_MESSAGES: Readonly<Record<PasswordPolicyFailure, string>> = {
  too_short: `password must have at least ${String(MIN_PASSWORD_LENGTH)} characters`,
  too_long: `password must have at most ${String(MAX_PASSWORD_LENGTH)} characters`,
  blank: 'password must not be only spaces or other characters that show nothing',
  same_as_email: "password must not be the account's email",
};

// Characters that show nothing on their own: whitespace, control characters (Cc, such as NUL), format characters (Cf,
// such as the zero-width space and the soft hyphen), and the Hangul fillers, letters that render as blank space.
const SHOWS_NOTHING_ONLY = /^[\p{White_Space}\p{Cc}\p{Cf}\u115F\u1160\u3164\uFFA0]*$/u;

/**
 * Why the password breaks the policy, or null when it follows it. The policy: 12 to 128 characters, counted as Unicode
 * code points (so a character outside the Basic Multilingual Plane counts once), not only characters that show nothing
 * (whitespace, control and format characters, the Hangul fillers), and not the account's own email, ignoring case and
 * surrounding whitespace. Everything else is allowed: the password is used exactly as typed.
 */
export function passwordPolicyFailure(
  password: string,
  email: string,
): PasswordPolicyFailure | null {
  // Array.from walks the string by code point, as the policy counts.
  const length = Array.from(password).length;
  if (length < MIN_PASSWORD_LENGTH) {
    return 'too_short';
  }
  if (length > MAX_PASSWORD_LENGTH) {
    return 'too_long';
  }
  if (SHOWS_NOTHING_ONLY.test(password)) {
    return 'blank';
  }
  if (password.trim().toLowerCase() === email.trim().toLowerCase()) {
    return 'same_as_email';
  }
  return null;
}
