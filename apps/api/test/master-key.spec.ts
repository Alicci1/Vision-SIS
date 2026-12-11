// VISIONSIS_MASTER_KEY: config loading takes only standard base64 of exactly 32 bytes, refuses anything else without
// repeating it, and holds the key as a MasterKey that never prints its bytes. Encryption itself: crypto-*.int.spec.ts.
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig, type EnvSource } from '../src/config/config';
import { MasterKey } from '../src/platform/crypto/master-key';
import { randomMasterKeyText } from './helpers/master-key';

const KEY_BYTES = 32;
// Short enough that the text checked for in the error is never found there by chance.
const SPACE_AT = 16;

const REQUIRED_ENV: EnvSource = {
  DATABASE_URL: 'postgres://app@localhost/visionsis',
  DATABASE_URL_MIGRATOR: 'postgres://migrator@localhost/visionsis',
};

// Bytes whose standard base64 holds + and /, the two characters base64url writes differently.
const PLUS_SLASH_BYTES = Buffer.alloc(KEY_BYTES, 0xfb);

function base64Of(bytes: number): string {
  return randomBytes(bytes).toString('base64');
}

function withSpaceInside(text: string): string {
  return `${text.slice(0, SPACE_AT)} ${text.slice(SPACE_AT)}`;
}

const INVALID_MASTER_KEYS: [string, string][] = [
  ['plain text', 'test-only-master-key-not-base64'],
  ['31 bytes', base64Of(KEY_BYTES - 1)],
  ['33 bytes', base64Of(KEY_BYTES + 1)],
  ['32 bytes without padding', base64Of(KEY_BYTES).replace(/=+$/, '')],
  ['32 bytes in base64url', PLUS_SLASH_BYTES.toString('base64url')],
  ['32 bytes and a line break', `${base64Of(KEY_BYTES)}\n`],
  ['32 bytes with a space inside', withSpaceInside(base64Of(KEY_BYTES))],
  ['32 bytes in hex', randomBytes(KEY_BYTES).toString('hex')],
];

/** What the attempt threw. Fails the test when it succeeded. */
function failureOfSync(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the attempt to fail');
}

describe('master key configuration', () => {
  it('takes base64 of exactly 32 bytes', () => {
    const config = loadConfig({ ...REQUIRED_ENV, VISIONSIS_MASTER_KEY: randomMasterKeyText() });
    expect(config.VISIONSIS_MASTER_KEY).toBeInstanceOf(MasterKey);
  });

  it('refuses a missing or empty master key, as .env.example leaves it', () => {
    expect(() => loadConfig(REQUIRED_ENV)).toThrow(/VISIONSIS_MASTER_KEY/);
    expect(() => loadConfig({ ...REQUIRED_ENV, VISIONSIS_MASTER_KEY: '' })).toThrow(
      /VISIONSIS_MASTER_KEY/,
    );
  });

  it.each(INVALID_MASTER_KEYS)('refuses %s without showing it', (_name, text) => {
    const error = failureOfSync(() => loadConfig({ ...REQUIRED_ENV, VISIONSIS_MASTER_KEY: text }));
    expect(error).toBeInstanceOf(Error);
    const shown = inspect(error, { depth: null, showHidden: true });
    expect(shown).toMatch(/VISIONSIS_MASTER_KEY: must be base64 of exactly 32 bytes/);
    expect(shown).not.toContain(text.trim());
  });

  it('never shows the master key when the configuration is printed', () => {
    const config = loadConfig({ ...REQUIRED_ENV, VISIONSIS_MASTER_KEY: randomMasterKeyText() });
    expect(inspect(config.VISIONSIS_MASTER_KEY, { depth: null, showHidden: true })).toBe(
      'MasterKey {}',
    );
    expect(JSON.stringify(config.VISIONSIS_MASTER_KEY)).toBe('{}');
  });
});
