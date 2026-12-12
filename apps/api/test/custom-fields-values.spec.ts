// The value rules of custom fields, without a database: what each data type accepts, how a required field and an
// empty value are told apart, and that every bad key gets exactly one of the four reasons.
import { describe, expect, it } from 'vitest';
import type { FieldDefinition, FieldDataType } from '../src/platform/custom-fields/field-types';
import { ValidationError } from '../src/platform/custom-fields/validation-error';
import { cleanValues } from '../src/platform/custom-fields/value-rules';

const OPTIONS = [
  { value: 'north', label: 'North' },
  { value: 'south', label: 'South' },
  { value: 'east', label: 'East' },
];
const CHOICE_TYPES: readonly FieldDataType[] = ['choice', 'multi_choice'];

function field(dataType: FieldDataType, extra: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    key: 'f',
    dataType,
    options: CHOICE_TYPES.includes(dataType) ? OPTIONS : null,
    required: false,
    sensitive: false,
    ...extra,
  };
}

/** The reasons cleanValues refuses the values with. Fails the test when it accepts them. */
function reasons(
  definitions: readonly FieldDefinition[],
  values: Record<string, unknown>,
): Record<string, string> {
  try {
    cleanValues(definitions, values);
  } catch (error: unknown) {
    if (error instanceof ValidationError) {
      return { ...error.fields };
    }
    throw error;
  }
  throw new Error('The values were accepted');
}

function clean(dataType: FieldDataType, value: unknown): Record<string, unknown> {
  return cleanValues([field(dataType)], { f: value });
}

function wrongType(dataType: FieldDataType, value: unknown): void {
  expect(reasons([field(dataType)], { f: value })).toEqual({ f: 'wrong_type' });
}

const LONG = 'x'.repeat(501);

describe('the value rules of custom fields', () => {
  it('text accepts a short string and refuses anything else', () => {
    expect(clean('text', 'Main building')).toEqual({ f: 'Main building' });
    for (const bad of [5, true, ['a'], { a: 1 }, 'two\nlines', 'bell\u0007', LONG, 'lone\ud800']) {
      wrongType('text', bad);
    }
  });

  it('text is stored in NFC and counted in code points', () => {
    expect(clean('text', 'Café')).toEqual({ f: 'Café' });
    expect(clean('text', '\u{1F600}'.repeat(500))).toEqual({ f: '\u{1F600}'.repeat(500) });
    wrongType('text', '\u{1F600}'.repeat(501));
  });

  it('long_text allows newline and tab and up to 10,000 code points', () => {
    expect(clean('long_text', 'one\n\ttwo')).toEqual({ f: 'one\n\ttwo' });
    expect(clean('long_text', 'y'.repeat(10_000))).toEqual({ f: 'y'.repeat(10_000) });
    for (const bad of ['y'.repeat(10_001), 'bell\u0007', 'nul\u0000', 7, {}]) {
      wrongType('long_text', bad);
    }
  });

  it('long_text stores a CRLF line break as LF, and still refuses a lone CR', () => {
    expect(clean('long_text', 'one\r\ntwo\r\n\r\nthree')).toEqual({ f: 'one\ntwo\n\nthree' });
    wrongType('long_text', 'one\rtwo');
    wrongType('text', 'one\r\ntwo');
  });

  it('text and long_text refuse format characters, as names do', () => {
    for (const dataType of ['text', 'long_text'] as const) {
      for (const bad of ['right‮left', 'zero​width', '﻿', 'soft­hyphen']) {
        wrongType(dataType, bad);
      }
    }
  });

  it('number accepts a finite JSON number only', () => {
    for (const good of [0, -3, 2.5, 1e21]) {
      expect(clean('number', good)).toEqual({ f: good });
    }
    for (const bad of ['5', NaN, Infinity, -Infinity, true, [1]]) {
      wrongType('number', bad);
    }
  });

  it('date accepts a real calendar date written YYYY-MM-DD', () => {
    for (const good of ['2026-12-10', '2024-02-29', '0001-01-01', '9999-12-31']) {
      expect(clean('date', good)).toEqual({ f: good });
    }
    for (const bad of [
      '2026-02-30',
      '2025-02-29',
      '2026-13-01',
      '2026-1-1',
      '0000-01-01',
      '2026-12-10T00:00:00Z',
      20261210,
    ]) {
      wrongType('date', bad);
    }
  });

  it('boolean accepts true and false only', () => {
    expect(clean('boolean', true)).toEqual({ f: true });
    expect(clean('boolean', false)).toEqual({ f: false });
    for (const bad of ['true', 1, 0, 'yes', []]) {
      wrongType('boolean', bad);
    }
  });

  it('choice accepts one option value; another string is not_an_option', () => {
    expect(clean('choice', 'south')).toEqual({ f: 'south' });
    expect(reasons([field('choice')], { f: 'west' })).toEqual({ f: 'not_an_option' });
    expect(reasons([field('choice')], { f: 'South' })).toEqual({ f: 'not_an_option' });
    wrongType('choice', 4);
    wrongType('choice', ['north']);
  });

  it('multi_choice accepts a list of distinct option values', () => {
    expect(clean('multi_choice', ['north', 'east'])).toEqual({ f: ['north', 'east'] });
    expect(reasons([field('multi_choice')], { f: ['north', 'west'] })).toEqual({
      f: 'not_an_option',
    });
    wrongType('multi_choice', 'north');
    wrongType('multi_choice', ['north', 3]);
    wrongType('multi_choice', ['north', 'north']);
  });

  it('a required field refuses a missing value, null, an empty string and an empty list as required', () => {
    const cases: [FieldDataType, unknown][] = [
      ['text', ''],
      ['long_text', ''],
      ['number', null],
      ['date', null],
      ['boolean', null],
      ['choice', ''],
      ['multi_choice', []],
      ['multi_choice', null],
    ];
    for (const [dataType, empty] of cases) {
      expect(reasons([field(dataType, { required: true })], { f: empty })).toEqual({
        f: 'required',
      });
    }
    expect(reasons([field('text', { required: true })], {})).toEqual({ f: 'required' });
    expect(clean('boolean', false)).toEqual({ f: false });
    expect(cleanValues([field('number', { required: true })], { f: 0 })).toEqual({ f: 0 });
  });

  it('a field that is not required treats null and a missing value as no value and leaves it out', () => {
    expect(clean('number', null)).toEqual({});
    expect(cleanValues([field('text')], {})).toEqual({});
  });

  it('an unknown key is unknown_field, and so is the key of a definition that is not live', () => {
    expect(reasons([field('text')], { other: 'x' })).toEqual({ other: 'unknown_field' });
    expect(reasons([], { f: 'x' })).toEqual({ f: 'unknown_field' });
    expect(reasons([field('text')], { ['__proto__']: 'x' })).toEqual({
      ['__proto__']: 'unknown_field',
    });
  });

  it('reports every bad key, each with exactly one reason, and returns only cleaned values when all pass', () => {
    const definitions = [
      field('text', { key: 'a', required: true }),
      field('number', { key: 'b' }),
      field('choice', { key: 'c' }),
      field('boolean', { key: 'd' }),
    ];
    expect(reasons(definitions, { b: 'x', c: 'west', e: 1 })).toEqual({
      a: 'required',
      b: 'wrong_type',
      c: 'not_an_option',
      e: 'unknown_field',
    });
    expect(cleanValues(definitions, { a: 'Café', b: 3, d: null })).toEqual({
      a: 'Café',
      b: 3,
    });
  });
});
