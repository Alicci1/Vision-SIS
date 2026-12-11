import { CryptoInputError } from './crypto-errors';

// With the u flag a surrogate pair reads as one code point, so only a lone surrogate is in the category Cs.
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * Throws CryptoInputError (ill_formed) when the text holds a lone surrogate, which UTF-8 encoding would change silently
 * into U+FFFD. The same test as String.prototype.isWellFormed, which the ES2022 library the repository compiles
 * against does not declare.
 */
export function requireWellFormed(text: string): void {
  if (LONE_SURROGATE.test(text)) {
    throw new CryptoInputError('ill_formed');
  }
}
