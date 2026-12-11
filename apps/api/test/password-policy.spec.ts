// The password policy: 12 to 128 characters, counted as Unicode code points, not only characters that show nothing
// (whitespace, control and format characters, the Hangul fillers), and not the account's own email, ignoring case and
// surrounding whitespace.
import { describe, expect, it } from 'vitest';
import { passwordPolicyFailure } from '../src/platform/auth/password-policy';

const EMAIL = 'ada.lovelace@example.test';

describe('password policy', () => {
  it.each([
    ['12 characters', 'a'.repeat(12)],
    ['128 characters', 'a'.repeat(128)],
    ['12 characters, four of them outside the BMP', 'ab😀cd😀ef😀gh😀'],
    ['inner spaces', 'correct horse battery'],
    ['the email inside a longer password', `${EMAIL} and more`],
    ['one letter among eleven invisible characters', `a${'\u200B'.repeat(11)}`],
    ['a Hangul syllable among fillers', `\u3164\uAC00${'\u3164'.repeat(10)}`],
  ])('accepts %s', (_label, password) => {
    expect(passwordPolicyFailure(password, EMAIL)).toBeNull();
  });

  it.each([
    ['11 characters', 'a'.repeat(11), 'too_short'],
    ['11 characters that are 14 UTF-16 units', 'ab😀cd😀ef😀gh😀'.slice(0, -2), 'too_short'],
    ['129 characters', 'a'.repeat(129), 'too_long'],
    ['129 characters that are 258 UTF-16 units', '😀'.repeat(129), 'too_long'],
    ['only spaces', ' '.repeat(12), 'blank'],
    ['only mixed whitespace', ' \t\n\u00A0\u2003'.repeat(3), 'blank'],
    ['only no-break and ideographic spaces', '\u00A0\u3000'.repeat(6), 'blank'],
    ['only zero-width spaces (format)', '\u200B'.repeat(12), 'blank'],
    ['only soft hyphens (format)', '\u00AD'.repeat(12), 'blank'],
    ['only right-to-left marks (format)', '\u200F'.repeat(12), 'blank'],
    ['only NUL (control)', '\u0000'.repeat(12), 'blank'],
    ['only other control characters', '\u0007\u001B\u007F\u0085'.repeat(3), 'blank'],
    ['only Hangul fillers U+3164', '\u3164'.repeat(12), 'blank'],
    ['only Hangul fillers U+115F', '\u115F'.repeat(12), 'blank'],
    ['only Hangul fillers U+1160', '\u1160'.repeat(12), 'blank'],
    ['only halfwidth Hangul fillers U+FFA0', '\uFFA0'.repeat(12), 'blank'],
    [
      'a mix of every kind that shows nothing',
      ' \u200B\u0000\u3164\u00AD\u115F'.repeat(2),
      'blank',
    ],
    ['the email', EMAIL, 'same_as_email'],
    ['the email in capitals', EMAIL.toUpperCase(), 'same_as_email'],
    ['the email with spaces around it', `  ${EMAIL}\t`, 'same_as_email'],
  ])('refuses %s', (_label, password, failure) => {
    expect(passwordPolicyFailure(password, EMAIL)).toBe(failure);
  });
});
