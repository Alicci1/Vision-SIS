// How a write of custom values stores the values of sensitive fields, without a database: checked first, then
// encrypted with the institution's cipher as the canonical JSON of the cleaned value, so every data type comes back as
// it was. On a change, a sensitive value that is not sent keeps its ciphertext, one sent replaces it, and null clears it.
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InstitutionCipher } from '../src/platform/crypto/institution-cipher';
import type { FieldDataType } from '../src/platform/custom-fields/field-types';
import {
  needsCipher,
  valuesToStore,
  type CustomValues,
  type ValueCipher,
  type WrittenDefinition,
} from '../src/platform/custom-fields/stored-values';
import { ValidationError } from '../src/platform/custom-fields/validation-error';
import { parseInstitutionId } from '../src/platform/ids';
import { failureOfSync, GOVERNMENT_ID } from './helpers/crypto';
import { CIPHERTEXT_FORMAT, expectNothingShown } from './helpers/crypto-values';

const DATA_KEY_BYTES = 32;
const OPTIONS = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
];
const CHOICE_TYPES: readonly FieldDataType[] = ['choice', 'multi_choice'];

function newCipher(): InstitutionCipher {
  return new InstitutionCipher(parseInstitutionId(randomUUID()), randomBytes(DATA_KEY_BYTES));
}

/** A live sensitive field, unless extra says otherwise. */
function field(
  key: string,
  dataType: FieldDataType,
  extra: Partial<WrittenDefinition> = {},
): WrittenDefinition {
  return {
    key,
    dataType,
    options: CHOICE_TYPES.includes(dataType) ? OPTIONS : null,
    required: false,
    sensitive: true,
    archived: false,
    ...extra,
  };
}

/** The value a stored ciphertext holds, decrypted and parsed. Only a test reads one. */
function opened(cipher: InstitutionCipher, stored: unknown): unknown {
  if (typeof stored !== 'string') {
    throw new Error('Expected a ciphertext');
  }
  const parsed: unknown = JSON.parse(cipher.decrypt(stored));
  return parsed;
}

interface Write {
  readonly definitions: readonly WrittenDefinition[];
  readonly sent: CustomValues;
  readonly stored?: CustomValues;
  readonly cipher: ValueCipher | null;
}

function store(write: Write): Record<string, unknown> {
  return valuesToStore({ stored: {}, pathPrefix: '', ...write });
}

/** The reasons the write is refused with. Fails the test when it is accepted. */
function refusedWith(write: Write): Record<string, string> {
  const error = failureOfSync(() => store(write));
  if (!(error instanceof ValidationError)) {
    throw new Error('Expected a ValidationError');
  }
  return { ...error.fields };
}

describe('the stored values of sensitive fields', () => {
  it('encrypts the canonical JSON of the cleaned value, so every data type comes back as it was', () => {
    const cipher = newCipher();
    const definitions = [
      field('text', 'text'),
      field('long', 'long_text'),
      field('count', 'number'),
      field('large', 'number'),
      field('day', 'date'),
      field('flag', 'boolean'),
      field('pick', 'choice'),
      field('picks', 'multi_choice'),
      field('shown', 'text', { sensitive: false }),
    ];
    const stored = store({
      definitions,
      cipher,
      sent: {
        text: 'Café',
        long: 'one\n\ttwo',
        count: 2.5,
        large: 1e21,
        day: '2026-12-10',
        flag: false,
        pick: 'a',
        picks: ['b', 'a'],
        shown: 'plain',
      },
    });
    const expected: Record<string, unknown> = {
      text: 'Café',
      long: 'one\n\ttwo',
      count: 2.5,
      large: 1e21,
      day: '2026-12-10',
      flag: false,
      pick: 'a',
      picks: ['b', 'a'],
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(stored[key], key).toMatch(CIPHERTEXT_FORMAT);
      const plaintext = cipher.decrypt(String(stored[key]));
      expect(plaintext.trimEnd(), key).toBe(JSON.stringify(value));
      expect(opened(cipher, stored[key]), key).toEqual(value);
    }
    expect(stored['shown']).toBe('plain');
    expect(Object.keys(stored).sort()).toEqual([...Object.keys(expected), 'shown'].sort());
  });

  it('pads the plaintext with spaces to a multiple of 32 bytes, so its length does not tell short values apart', () => {
    const cipher = newCipher();
    const definitions = [
      field('flag', 'boolean'),
      field('pick', 'choice', {
        options: [
          { value: 'n', label: 'N' },
          { value: 'northwest', label: 'Northwest' },
        ],
      }),
      field('text', 'text'),
    ];
    const lengths = (sent: CustomValues): number[] => {
      const stored = store({ definitions, cipher, sent });
      return Object.keys(sent).map((key) => String(stored[key]).length);
    };
    expect(lengths({ flag: true, pick: 'n' })).toEqual(lengths({ flag: false, pick: 'northwest' }));
    // JSON of 32 bytes needs no padding; one byte more takes the next 32.
    for (const [text, bytes] of [
      ['x'.repeat(30), 32],
      ['x'.repeat(31), 64],
      ['é'.repeat(15), 32],
      ['', 32],
    ] as const) {
      const stored = store({ definitions, cipher, sent: { text } })['text'];
      const plaintext = cipher.decrypt(String(stored));
      expect(Buffer.byteLength(plaintext), text).toBe(bytes);
      expect(opened(cipher, stored), text).toBe(text);
    }
  });

  it('needs the cipher only for a value of a sensitive field, or of a key it does not know yet', () => {
    const definitions = [
      field('secret', 'text'),
      field('plain', 'text', { sensitive: false }),
      field('old_plain', 'text', { sensitive: false, archived: true }),
    ];
    expect(needsCipher(definitions, {})).toBe(false);
    expect(needsCipher(definitions, { plain: 'x', old_plain: 'y', secret: null })).toBe(false);
    expect(needsCipher(definitions, { secret: 'x' })).toBe(true);
    // A key with no definition is refused, unless its field is made sensitive meanwhile: it cannot be told yet.
    expect(needsCipher(definitions, { plain: 'x', made_meanwhile: 'y' })).toBe(true);
    expect(needsCipher(definitions, { made_meanwhile: null })).toBe(false);
  });

  it('checks before it encrypts: a refused value is named with its reason and nothing is encrypted', () => {
    const encrypted: string[] = [];
    const cipher = newCipher();
    const counting: ValueCipher = {
      encrypt: (plaintext) => {
        encrypted.push(plaintext);
        return cipher.encrypt(plaintext);
      },
    };
    const definitions = [
      field('pin', 'number'),
      field('id_number', 'text'),
      field('code', 'text', { required: true }),
    ];
    expect(
      refusedWith({ definitions, cipher: counting, sent: { pin: 'x', id_number: GOVERNMENT_ID } }),
    ).toEqual({ pin: 'wrong_type', code: 'required' });
    expect(encrypted).toEqual([]);
  });

  it('on a change keeps the ciphertext of a value not sent, replaces one sent, and clears one sent as null', () => {
    const cipher = newCipher();
    const definitions = [
      field('kept', 'number'),
      field('replaced', 'text'),
      field('cleared', 'text'),
      field('shown', 'text', { sensitive: false }),
    ];
    const first = store({
      definitions,
      cipher,
      sent: { kept: 7, replaced: GOVERNMENT_ID, cleared: 'gone soon', shown: 'one' },
    });
    const second = store({
      definitions,
      cipher,
      stored: first,
      sent: { replaced: 'new value', cleared: null },
    });
    // Kept exactly: never decrypted, re-checked or encrypted again.
    expect(second['kept']).toBe(first['kept']);
    expect(second['replaced']).toMatch(CIPHERTEXT_FORMAT);
    expect(second['replaced']).not.toBe(first['replaced']);
    expect(opened(cipher, second['replaced'])).toBe('new value');
    expect(second).not.toHaveProperty('cleared');
    expect(second['shown']).toBe('one');
  });

  it('counts a kept ciphertext as the value of a required field, and refuses null or no value as required', () => {
    const cipher = newCipher();
    const definitions = [field('code', 'text', { required: true })];
    expect(refusedWith({ definitions, cipher, sent: {} })).toEqual({ code: 'required' });
    const first = store({ definitions, cipher, sent: { code: 'A1' } });
    expect(store({ definitions, cipher, stored: first, sent: {} })).toEqual(first);
    expect(refusedWith({ definitions, cipher, stored: first, sent: { code: null } })).toEqual({
      code: 'required',
    });
  });

  it('keeps the stored values of a field that is no longer live as they are, and refuses to write one', () => {
    const cipher = newCipher();
    const live = [field('old', 'text')];
    const first = store({ definitions: live, cipher, sent: { old: 'kept as it was' } });
    const archived = [field('old', 'text', { archived: true }), field('other', 'text')];
    const second = store({ definitions: archived, cipher, stored: first, sent: { other: 'x' } });
    expect(Object.keys(second).sort()).toEqual(['old', 'other']);
    expect(second['old']).toBe(first['old']);
    expect(opened(cipher, second['other'])).toBe('x');
    expect(
      refusedWith({ definitions: archived, cipher, stored: first, sent: { old: 'new' } }),
    ).toEqual({ old: 'unknown_field' });
  });

  it('refuses to store a sensitive value without a cipher, naming no value', () => {
    const definitions = [field('id_number', 'text')];
    const error = failureOfSync(() =>
      store({ definitions, cipher: null, sent: { id_number: GOVERNMENT_ID } }),
    );
    expect(error).toBeInstanceOf(Error);
    expectNothingShown(error, []);
    expect(store({ definitions, cipher: null, sent: { id_number: null } })).toEqual({});
  });
});
