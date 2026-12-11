// RFC 4648 base32, upper case and without padding: how authenticator apps take a one-time-code secret.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BITS_PER_CHARACTER = 5;
const BITS_PER_BYTE = 8;
const CHARACTER_MASK = 0b11111;
const BYTE_MASK = 0xff;

/** Bits kept between steps: fewer than one character's or one byte's worth, so the number never grows. */
function lowBits(value: number, bits: number): number {
  return value & ((1 << bits) - 1);
}

/** The bytes in base32, without padding. */
export function base32Encode(bytes: Uint8Array): string {
  let text = '';
  let pending = 0;
  let bits = 0;
  for (const byte of bytes) {
    pending = (pending << BITS_PER_BYTE) | byte;
    bits += BITS_PER_BYTE;
    while (bits >= BITS_PER_CHARACTER) {
      bits -= BITS_PER_CHARACTER;
      text += ALPHABET.charAt((pending >>> bits) & CHARACTER_MASK);
    }
    pending = lowBits(pending, bits);
  }
  if (bits > 0) {
    text += ALPHABET.charAt((pending << (BITS_PER_CHARACTER - bits)) & CHARACTER_MASK);
  }
  return text;
}

/**
 * The bytes a base32 text holds. Accepts only what base32Encode writes: upper-case letters and 2 to 7, no padding, a
 * length that ends on a whole byte, and zero bits after the last byte. Throws otherwise, without the text.
 */
export function base32Decode(text: string): Buffer {
  const bytes: number[] = [];
  let pending = 0;
  let bits = 0;
  for (const character of text) {
    const value = ALPHABET.indexOf(character);
    if (value < 0) {
      throw new Error('Not canonical base32');
    }
    pending = (pending << BITS_PER_CHARACTER) | value;
    bits += BITS_PER_CHARACTER;
    if (bits >= BITS_PER_BYTE) {
      bits -= BITS_PER_BYTE;
      bytes.push((pending >>> bits) & BYTE_MASK);
    }
    pending = lowBits(pending, bits);
  }
  // A whole character left over, or bits that are not zero, is never what base32Encode writes.
  if (bits >= BITS_PER_CHARACTER || pending !== 0) {
    throw new Error('Not canonical base32');
  }
  return Buffer.from(bytes);
}
