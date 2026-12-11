import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashSessionToken,
  isSessionToken,
  newSessionToken,
} from '../src/platform/auth/session-token';

const TOKEN_BYTES = 32;

describe('session tokens', () => {
  it('are 256 random bits in base64url', () => {
    const token = newSessionToken();
    expect(isSessionToken(token)).toBe(true);
    expect(Buffer.from(token, 'base64url')).toHaveLength(TOKEN_BYTES);
    expect(Buffer.from(token, 'base64url').toString('base64url')).toBe(token);
  });

  it('are never repeated', () => {
    const tokens = new Set(Array.from({ length: 100 }, () => newSessionToken()));
    expect(tokens.size).toBe(100);
  });

  it('are stored as their SHA-256', () => {
    const token = newSessionToken();
    expect(hashSessionToken(token)).toEqual(createHash('sha256').update(token).digest());
  });

  it.each(['', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}=`, `${'A'.repeat(42)}+`, ' '])(
    'are not %j',
    (value) => {
      expect(isSessionToken(value)).toBe(false);
    },
  );
});
