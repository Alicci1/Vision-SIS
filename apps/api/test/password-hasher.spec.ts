import { beforeAll, describe, expect, it } from 'vitest';
import { Argon2PasswordHasher } from '../src/platform/auth/password-hasher';

// argon2id, 64 MiB, 3 passes, 4 lanes: above OWASP's minimum of 19 MiB, 2 passes, 1 lane.
const PINNED_PARAMETERS = /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/;
const PASSWORD = 'invented password';

describe('Argon2PasswordHasher', () => {
  let hasher: Argon2PasswordHasher;

  beforeAll(async () => {
    hasher = await Argon2PasswordHasher.create();
  });

  it('hashes with argon2id at the pinned cost', async () => {
    expect(await hasher.hash(PASSWORD)).toMatch(PINNED_PARAMETERS);
  });

  it('salts every hash', async () => {
    expect(await hasher.hash(PASSWORD)).not.toBe(await hasher.hash(PASSWORD));
  });

  it('accepts the password a hash was made from and nothing else', async () => {
    const stored = await hasher.hash(PASSWORD);
    expect(await hasher.verify(stored, PASSWORD)).toBe(true);
    expect(await hasher.verify(stored, `${PASSWORD} `)).toBe(false);
    expect(await hasher.verify(stored, PASSWORD.toUpperCase())).toBe(false);
  });

  it('accepts nothing when there is no stored hash', async () => {
    expect(await hasher.verify(null, PASSWORD)).toBe(false);
    expect(await hasher.verify(null, '')).toBe(false);
  });
});
