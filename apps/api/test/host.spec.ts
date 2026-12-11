import { describe, expect, it } from 'vitest';
import { matchHost, parseHostHeader } from '../src/platform/tenancy/host';

const BASE_DOMAIN = 'test.local';
const LONGEST_LABEL = 'a'.repeat(63);

describe('parseHostHeader', () => {
  it.each([
    ['cci.test.local', 'cci.test.local'],
    ['CCI.Test.Local', 'cci.test.local'],
    ['cci.test.local:5173', 'cci.test.local'],
    ['cci.test.local:65535', 'cci.test.local'],
    ['sis.example.edu', 'sis.example.edu'],
    ['my-school.test.local', 'my-school.test.local'],
    [`${LONGEST_LABEL}.test.local`, `${LONGEST_LABEL}.test.local`],
  ])('reads %j as %j', (header, hostname) => {
    expect(parseHostHeader(header)).toBe(hostname);
  });

  it.each([
    undefined,
    '',
    ' ',
    'cci.test.local.',
    '.cci.test.local',
    'cci..test.local',
    'cci.test.local:',
    'cci.test.local:0',
    'cci.test.local:65536',
    'cci.test.local:5173:1',
    'cci.test.local:abc',
    '[::1]:3000',
    '127.0.0.1:3000:',
    'user@cci.test.local',
    'cci.test.local/path',
    'cci test.local',
    '-cci.test.local',
    'cci-.test.local',
    'cci_school.test.local',
    `${LONGEST_LABEL}a.test.local`,
    `${'a.'.repeat(127)}local`,
    // The Kelvin sign lowercases to an ASCII k, so case folding must not run before the character check.
    '\u212Aci.test.local',
    'cci.test.local\u0000',
  ])('refuses %j', (header) => {
    expect(parseHostHeader(header)).toBeNull();
  });
});

describe('matchHost', () => {
  it('reads one label under the base domain as a slug', () => {
    expect(matchHost('cci.test.local', BASE_DOMAIN)).toEqual({ kind: 'slug', slug: 'cci' });
  });

  it('reads any other host as a custom domain', () => {
    expect(matchHost('sis.example.edu', BASE_DOMAIN)).toEqual({
      kind: 'customDomain',
      domain: 'sis.example.edu',
    });
    expect(matchHost('cci.test.local.evil.com', BASE_DOMAIN)).toEqual({
      kind: 'customDomain',
      domain: 'cci.test.local.evil.com',
    });
    expect(matchHost('xtest.local', BASE_DOMAIN)).toEqual({
      kind: 'customDomain',
      domain: 'xtest.local',
    });
  });

  it.each(['test.local', 'a.cci.test.local', 'deep.a.cci.test.local'])(
    'matches nothing for %j, which is the base domain or more than one label under it',
    (host) => {
      expect(matchHost(host, BASE_DOMAIN)).toBeNull();
    },
  );
});
