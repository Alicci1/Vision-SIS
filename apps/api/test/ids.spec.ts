import { describe, expect, it } from 'vitest';
import { parseAccountId, parseInstitutionId, parseSessionId } from '../src/platform/ids';

const VALID_UUID = '3f1c2a9e-8b7d-4c6e-9a5f-0d1e2f3a4b5c';
const NOT_UUIDS: unknown[] = [
  '',
  'not-a-uuid',
  ` ${VALID_UUID}`,
  `${VALID_UUID}'; reset all; --`,
  42,
  null,
  undefined,
];

describe.each([
  ['parseInstitutionId', parseInstitutionId, /institution id/],
  ['parseAccountId', parseAccountId, /account id/],
  ['parseSessionId', parseSessionId, /session id/],
] as const)('%s', (_name, parse, message) => {
  it('accepts a UUID', () => {
    expect(parse(VALID_UUID)).toBe(VALID_UUID);
  });

  it.each(NOT_UUIDS)('rejects %j', (value) => {
    expect(() => parse(value)).toThrow(message);
  });
});
