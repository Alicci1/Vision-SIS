import { createHmac } from 'node:crypto';
import { CryptoInputError } from './crypto-errors';
import { requireWellFormed } from './well-formed-text';

// Removed from identifiers: whitespace and separators (\s, \p{Z}), dash punctuation (\p{Pd}), the minus sign U+2212,
// and format characters (\p{Cf}), which include the zero-width space and the soft hyphen.
const IGNORED_IN_IDENTIFIERS = /[\s\p{Z}\p{Pd}\u2212\p{Cf}]/gu;

/**
 * An identifier as a blind index compares it, so that the usual ways of writing one number match:
 * 1. Unicode NFKC, so full-width digits, letters and hyphens become their ASCII forms;
 * 2. lowercase;
 * 3. every whitespace and separator character, every dash (hyphen-minus, hyphen, non-breaking hyphen, en and em
 *    dashes and the rest of \p{Pd}), the minus sign, and every format character (zero-width spaces and joiners, the
 *    soft hyphen) removed.
 * So 123-45-6789, 123 45 6789, 123–45–6789 and １２３－４５－６７８９ give one index. Other punctuation, such as dots,
 * slashes and parentheses, is kept and still tells values apart.
 */
function normaliseIdentifier(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(IGNORED_IN_IDENTIFIERS, '');
}

/**
 * The blind index of an identifier: HMAC-SHA-256 of its normalised form under the key, in lowercase hex. Throws
 * CryptoInputError when the value is not well-formed text (ill_formed) or nothing is left after normalisation (empty).
 */
export function blindIndexOf(key: Buffer, value: string): string {
  requireWellFormed(value);
  const normalised = normaliseIdentifier(value);
  if (normalised === '') {
    throw new CryptoInputError('empty');
  }
  return createHmac('sha256', key).update(normalised, 'utf8').digest('hex');
}
