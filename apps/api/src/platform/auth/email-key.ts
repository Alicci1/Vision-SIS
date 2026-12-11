import { z } from 'zod';

/** The longest email address SMTP can carry (RFC 5321), and so the longest any request may send. */
export const MAX_EMAIL_LENGTH = 254;
/** The longest password a request may send: it bounds the work argon2 does for one request. */
export const MAX_SUBMITTED_PASSWORD_LENGTH = 1024;

const emailKeySchema = z.string().trim().toLowerCase().brand<'EmailKey'>();

// A control character: C0 (U+0000 to U+001F), DEL (U+007F) or C1 (U+0080 to U+009F).
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * A submitted email, trimmed and lowercased. The account lookup and the sign-in throttle both take this type, so
 * they always work on the same value. Only normaliseEmail produces one.
 */
export type EmailKey = z.infer<typeof emailKeySchema>;

/** The one normalisation of a submitted email: surrounding whitespace removed, then lowercased. */
export function normaliseEmail(email: string): EmailKey {
  return emailKeySchema.parse(email);
}

/**
 * True when the email, as the sign-in uses it, holds a control character. Only the surrounding whitespace that
 * normaliseEmail removes may contain one. No email address has a control character, and the database cannot hold a
 * NUL in text.
 */
export function hasControlCharacter(email: string): boolean {
  return CONTROL_CHARACTER.test(normaliseEmail(email));
}
