// GET /api/v1/campuses?customKey=<key>&customValue=<value>: an exact match on one custom value. The value is read as the
// definition's data type; for a multi_choice field it means "contains this option". An unknown, archived or sensitive
// key, a value of the wrong type, or one parameter without the other is 400. Archived campuses and other schools'
// campuses never match.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, signedInWith } from './helpers/access';
import { CCI_HOST, OAK_HOST, startAuthFixture, type AuthFixture } from './helpers/auth';
import {
  campusApi,
  campusBody,
  campusesOf,
  campusOf,
  defineField,
  optionsOf,
  type CampusApi,
} from './helpers/custom-fields';

const MANAGE = 'platform.campus.manage';

describe('filtering campuses by a custom value', () => {
  let fx: AuthFixture;
  let cci: CampusApi;
  let oak: CampusApi;
  const ids = new Map<string, string>();

  beforeAll(async () => {
    fx = await startAuthFixture();
    const member = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE],
    });
    cci = campusApi(fx.api, CCI_HOST, member.cookie);
    const oakMember = await signedInWith(fx, {
      institution: fx.oak,
      host: OAK_HOST,
      permissions: [MANAGE],
    });
    oak = campusApi(fx.api, OAK_HOST, oakMember.cookie);
    for (const [key, dataType] of [
      ['town', 'text'],
      ['notes', 'long_text'],
      ['seats', 'number'],
      ['opened', 'date'],
      ['boarding', 'boolean'],
    ] as const) {
      await defineField(fx, fx.cci, { key, dataType });
    }
    await defineField(fx, fx.cci, {
      key: 'zone',
      dataType: 'choice',
      options: optionsOf('n', 's'),
    });
    await defineField(fx, fx.cci, {
      key: 'tags',
      dataType: 'multi_choice',
      options: optionsOf('a', 'b', 'c'),
    });
    await defineField(fx, fx.cci, { key: 'hidden', dataType: 'text', sensitive: true });
    await defineField(fx, fx.cci, { key: 'retired', dataType: 'text', archived: true });
    await defineField(fx, fx.oak, { key: 'town', dataType: 'text' });
    const make = async (name: string, values: Record<string, unknown>): Promise<void> => {
      ids.set(name, campusOf(await cci.create(campusBody(name, values)).expect(201)).id);
    };
    await make('one', {
      town: 'Fresno',
      notes: 'Line\nbreak',
      seats: 40,
      opened: '2020-01-31',
      boarding: true,
      zone: 'n',
      tags: ['a', 'b'],
      hidden: 'h',
    });
    await make('two', {
      town: 'Fresno',
      seats: 40.5,
      opened: '2021-02-01',
      boarding: false,
      zone: 's',
      tags: ['b'],
    });
    await make('three', { town: 'Café', seats: 0, tags: ['c'] });
    await make('four', {});
    await oak.create(campusBody('Oak campus', { town: 'Fresno' })).expect(201);
    const archived = campusOf(await cci.create(campusBody('five', { town: 'Fresno' })).expect(201));
    await cci.archive(archived.id).expect(204);
  });

  afterAll(async () => {
    await fx.close();
  });

  async function names(key: string, value: string): Promise<string[]> {
    const response = await cci
      .list(`?customKey=${key}&customValue=${encodeURIComponent(value)}`)
      .expect(200);
    return campusesOf(response)
      .map((campus) => campus.name)
      .sort();
  }

  it('matches text and long_text exactly, in NFC', async () => {
    expect(await names('town', 'Fresno')).toEqual(['one', 'two']);
    expect(await names('town', 'fresno')).toEqual([]);
    expect(await names('town', 'Fres')).toEqual([]);
    expect(await names('town', 'Café')).toEqual(['three']);
    expect(await names('notes', 'Line\nbreak')).toEqual(['one']);
  });

  it('matches a number by value, not by spelling', async () => {
    expect(await names('seats', '40')).toEqual(['one']);
    expect(await names('seats', '40.0')).toEqual(['one']);
    expect(await names('seats', '40.5')).toEqual(['two']);
    expect(await names('seats', '0')).toEqual(['three']);
    expect(await names('seats', '41')).toEqual([]);
  });

  it('matches a date, a boolean and a choice', async () => {
    expect(await names('opened', '2020-01-31')).toEqual(['one']);
    expect(await names('boarding', 'true')).toEqual(['one']);
    expect(await names('boarding', 'false')).toEqual(['two']);
    expect(await names('zone', 's')).toEqual(['two']);
  });

  it('matches a multi_choice field that contains the option', async () => {
    expect(await names('tags', 'b')).toEqual(['one', 'two']);
    expect(await names('tags', 'a')).toEqual(['one']);
    expect(await names('tags', 'c')).toEqual(['three']);
  });

  it('matches long_text written with CRLF line breaks, which are stored as LF', async () => {
    const made = campusOf(
      await cci.create(campusBody('crlf', { notes: 'Two\r\nlines' })).expect(201),
    );
    expect(made.customValues).toEqual({ notes: 'Two\nlines' });
    expect(await names('notes', 'Two\r\nlines')).toEqual(['crlf']);
    expect(await names('notes', 'Two\nlines')).toEqual(['crlf']);
    expect(await names('notes', 'Line\r\nbreak')).toEqual(['one']);
  });

  it('reads the value by the rules of a write: outside the options or not of the type is 400, never 500', async () => {
    const refused: [string, string, string][] = [
      ['zone', 'w', 'not_an_option'],
      ['zone', 'N', 'not_an_option'],
      ['zone', '', 'not_an_option'],
      ['zone', '\u0000', 'not_an_option'],
      ['tags', 'z', 'not_an_option'],
      ['tags', 'a\u0000', 'not_an_option'],
      ['tags', '["a"]', 'not_an_option'],
      ['town', '\u0000', 'wrong_type'],
      ['town', 'two\nlines', 'wrong_type'],
      ['town', 'zero​width', 'wrong_type'],
      ['notes', 'nul\u0000', 'wrong_type'],
      ['notes', 'lone\rreturn', 'wrong_type'],
      ['seats', 'many', 'wrong_type'],
      ['opened', '2026-02-30', 'wrong_type'],
      ['boarding', 'maybe', 'wrong_type'],
    ];
    for (const [key, value, reason] of refused) {
      const response = await cci
        .list(`?customKey=${key}&customValue=${encodeURIComponent(value)}`)
        .expect(400);
      expect(errorOf(response).fields, `${key}=${JSON.stringify(value)}`).toEqual({
        customValue: reason,
      });
    }
    // As the review sent them: a raw NUL, and bytes that are not UTF-8 (read as U+FFFD).
    for (const query of [
      'zone&customValue=%00',
      'tags&customValue=a%00',
      'zone&customValue=%ED%A0%80',
    ]) {
      const response = await cci.list(`?customKey=${query}`).expect(400);
      expect(errorOf(response).fields, query).toEqual({ customValue: 'not_an_option' });
    }
    expect(errorOf(await cci.list('?customKey=town&customValue=%00').expect(400)).fields).toEqual({
      customValue: 'wrong_type',
    });
  });

  it('never matches an archived campus or another school’s, and returns the campus in full', async () => {
    const found = campusesOf(await cci.list('?customKey=town&customValue=Fresno').expect(200));
    expect(found.map((campus) => campus.name).sort()).toEqual(['one', 'two']);
    expect(found.find((campus) => campus.name === 'one')?.customValues).not.toHaveProperty(
      'hidden',
    );
    expect(
      campusesOf(await oak.list('?customKey=town&customValue=Fresno').expect(200)),
    ).toHaveLength(1);
  });

  it('refuses an unknown, archived or sensitive key, with the filter fields named', async () => {
    for (const key of ['nothing', 'retired', 'hidden', 'Town', '__proto__']) {
      const response = await cci.list(`?customKey=${key}&customValue=x`).expect(400);
      expect(Object.keys(errorOf(response).fields ?? {})).toEqual(['customKey']);
    }
  });

  it('refuses a value that is not of the data type, and one parameter without the other', async () => {
    const bad: [string, string][] = [
      ['seats', 'many'],
      ['seats', ''],
      ['seats', 'Infinity'],
      ['opened', '2026-02-30'],
      ['opened', '31/01/2020'],
      ['boarding', 'maybe'],
      ['boarding', '1'],
    ];
    for (const [key, value] of bad) {
      const response = await cci
        .list(`?customKey=${key}&customValue=${encodeURIComponent(value)}`)
        .expect(400);
      expect(Object.keys(errorOf(response).fields ?? {})).toEqual(['customValue']);
    }
    await cci.list('?customKey=town').expect(400);
    await cci.list('?customValue=Fresno').expect(400);
    await cci.list('?customKey=town&customKey=seats&customValue=1').expect(400);
    await cci.list('?other=1').expect(400);
  });
});
