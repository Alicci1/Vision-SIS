import { describe, expect, it } from 'vitest';
import { hasControlCharacter, normaliseEmail } from '../src/platform/auth/email-key';

describe('normaliseEmail', () => {
  it.each([
    ['ada@example.test', 'ada@example.test'],
    ['Ada@Example.TEST', 'ada@example.test'],
    ['  ada@example.test\t\n', 'ada@example.test'],
    [' ADA@EXAMPLE.TEST ', 'ada@example.test'],
  ])('turns %j into %j', (submitted, key) => {
    expect(normaliseEmail(submitted)).toBe(key);
  });

  it('leaves the inside of the email as it is', () => {
    expect(normaliseEmail('ada lovelace@example.test')).toBe('ada lovelace@example.test');
  });
});

describe('hasControlCharacter', () => {
  it.each([
    ['a NUL', 'a\u0000b@example.test'],
    ['a NUL at the end', 'ada@example.test\u0000'],
    ['a NUL before trailing spaces', 'ada@example.test\u0000 '],
    ['a C0 control', 'a\u0001b@example.test'],
    ['a tab inside', 'a\tb@example.test'],
    ['a line break inside', 'a\nb@example.test'],
    ['a DEL', 'a\u007fb@example.test'],
    ['the first C1 control', 'a\u0080b@example.test'],
    ['a next-line control, which trimming keeps', 'ada@example.test\u0085'],
    ['the last C1 control', 'a\u009fb@example.test'],
  ])('finds %s', (_case, email) => {
    expect(hasControlCharacter(email)).toBe(true);
  });

  it.each([
    ['a plain email', 'ada@example.test'],
    ['whitespace that the sign-in trims', ' \tada@example.test\r\n'],
    ['a space inside', 'ada lovelace@example.test'],
    ['letters beyond ASCII', 'adá@example.test'],
  ])('finds none in %s', (_case, email) => {
    expect(hasControlCharacter(email)).toBe(false);
  });
});
