// Sensitive custom values at rest. Each is stored in custom_values as a ciphertext under the school's key, never as its
// plaintext, so the plaintext never reaches the audit log either; a ciphertext of one school does not decrypt for
// another; and a change keeps, replaces or clears it as it does any value. The API never returns one. What the routes
// return and filter: campuses.int.spec.ts and campuses-filter.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Crypto } from '../src/platform/crypto/crypto.service';
import { errorOf, signedInWith } from './helpers/access';
import { bodyOf } from './helpers/app';
import { loggedChanges, TENANT_LOG, wholeLogText } from './helpers/audit-log';
import { CCI_HOST, OAK_HOST, startAuthFixture, type AuthFixture } from './helpers/auth';
import { failureOfSync, GOVERNMENT_ID } from './helpers/crypto';
import { CIPHERTEXT_FORMAT, expectRefused, secretsIn } from './helpers/crypto-values';
import {
  campusApi,
  campusBody,
  campusOf,
  defineField,
  openedValue,
  storedValues,
  type CampusApi,
} from './helpers/custom-fields';
import { ctxFor } from './helpers/tenancy';

const MANAGE = 'platform.campus.manage';
// Invented, from the range reserved for advertising, as GOVERNMENT_ID is.
const SECOND_ID = '987-65-4329';

describe('sensitive custom values at rest', () => {
  let fx: AuthFixture;
  let cci: CampusApi;
  let oak: CampusApi;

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
    await defineField(fx, fx.cci, { key: 'tax_id', dataType: 'text', sensitive: true });
    await defineField(fx, fx.cci, { key: 'badge', dataType: 'number', sensitive: true });
    await defineField(fx, fx.cci, { key: 'motto', dataType: 'text' });
    await defineField(fx, fx.oak, {
      key: 'tax_id',
      dataType: 'text',
      sensitive: true,
      required: true,
    });
  });

  afterAll(async () => {
    await fx.close();
  });

  it('stores a sensitive value as a v1 ciphertext of the school’s key, never as its plaintext', async () => {
    const response = await cci
      .create(campusBody('Sealed', { tax_id: GOVERNMENT_ID, badge: 7, motto: 'm' }))
      .expect(201);
    const made = campusOf(response);
    expect(made.customValues).toEqual({ motto: 'm' });
    const stored = await storedValues(fx, made.id);
    expect(Object.keys(stored).sort()).toEqual(['badge', 'motto', 'tax_id']);
    expect(stored['motto']).toBe('m');
    expect(stored['tax_id']).toMatch(CIPHERTEXT_FORMAT);
    expect(stored['badge']).toMatch(CIPHERTEXT_FORMAT);
    expect(JSON.stringify(stored)).not.toContain(GOVERNMENT_ID);
    expect(JSON.stringify(bodyOf(response))).not.toContain(GOVERNMENT_ID);
    // The ciphertext holds the canonical JSON of the cleaned value, so the number comes back a number.
    expect(await openedValue(fx, fx.cci, stored['tax_id'])).toBe(GOVERNMENT_ID);
    expect(await openedValue(fx, fx.cci, stored['badge'])).toBe(7);
  });

  it('keeps the plaintext out of the audit log, which records the ciphertext', async () => {
    const made = campusOf(
      await cci.create(campusBody('Logged', { tax_id: GOVERNMENT_ID })).expect(201),
    );
    await cci.update(made.id, { customValues: { tax_id: SECOND_ID } }).expect(200);
    await cci.update(made.id, { customValues: { tax_id: null } }).expect(200);
    const entries = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, 'platform.campus', made.id);
    expect(entries.map((entry) => entry.action)).toEqual(['insert', 'update', 'update']);
    const loggedValues = entries.map((entry) =>
      z.record(z.string(), z.string()).parse(entry.new_row?.['custom_values']),
    );
    expect(loggedValues.map((values) => Object.keys(values))).toEqual([['tax_id'], ['tax_id'], []]);
    for (const values of loggedValues.slice(0, 2)) {
      expect(values['tax_id']).toMatch(CIPHERTEXT_FORMAT);
    }
    const log = await wholeLogText(fx.testDb.adminUrl, TENANT_LOG);
    expect(log).toContain(made.id);
    expect(log).not.toContain(GOVERNMENT_ID);
    expect(log).not.toContain(SECOND_ID);
  });

  it('cannot be decrypted with another school’s cipher', async () => {
    const made = campusOf(
      await cci.create(campusBody('Own key', { tax_id: GOVERNMENT_ID })).expect(201),
    );
    const ciphertext = String((await storedValues(fx, made.id))['tax_id']);
    const oaksCipher = await fx.app.get(Crypto).forWriting(fx.oak.id);
    const error = failureOfSync(() => oaksCipher.decrypt(ciphertext));
    expectRefused(error, 'not_authentic', secretsIn(ciphertext));
    expect(await openedValue(fx, fx.cci, ciphertext)).toBe(GOVERNMENT_ID);
  });

  it('keeps the ciphertext of a value not sent, replaces one sent, and clears one sent as null', async () => {
    const made = campusOf(
      await cci
        .create(campusBody('Changes', { tax_id: GOVERNMENT_ID, badge: 1, motto: 'one' }))
        .expect(201),
    );
    const first = await storedValues(fx, made.id);
    await cci.update(made.id, { name: 'Renamed' }).expect(200);
    await cci.update(made.id, { customValues: { motto: 'two', badge: 2 } }).expect(200);
    const second = await storedValues(fx, made.id);
    // Kept exactly: never decrypted or encrypted again.
    expect(second['tax_id']).toBe(first['tax_id']);
    expect(second['motto']).toBe('two');
    expect(second['badge']).not.toBe(first['badge']);
    expect(await openedValue(fx, fx.cci, second['badge'])).toBe(2);
    await cci.update(made.id, { customValues: { tax_id: SECOND_ID } }).expect(200);
    const third = await storedValues(fx, made.id);
    expect(third['tax_id']).toMatch(CIPHERTEXT_FORMAT);
    expect(third['tax_id']).not.toBe(first['tax_id']);
    expect(await openedValue(fx, fx.cci, third['tax_id'])).toBe(SECOND_ID);
    await cci.update(made.id, { customValues: { tax_id: null, badge: null } }).expect(200);
    expect(await storedValues(fx, made.id)).toEqual({ motto: 'two' });
  });

  it('counts a kept ciphertext as the value of a required field, and refuses to clear it', async () => {
    expect(errorOf(await oak.create(campusBody('No id')).expect(400)).fields).toEqual({
      'customValues.tax_id': 'required',
    });
    const made = campusOf(
      await oak.create(campusBody('Has id', { tax_id: GOVERNMENT_ID })).expect(201),
    );
    const before = await storedValues(fx, made.id);
    await oak.update(made.id, { customValues: {} }).expect(200);
    expect(
      errorOf(await oak.update(made.id, { customValues: { tax_id: null } }).expect(400)).fields,
    ).toEqual({
      'customValues.tax_id': 'required',
    });
    expect(await storedValues(fx, made.id)).toEqual(before);
    expect(await openedValue(fx, fx.oak, before['tax_id'])).toBe(GOVERNMENT_ID);
  });

  it('stores true and false at the same length', async () => {
    await defineField(fx, fx.cci, { key: 'secret_flag', dataType: 'boolean', sensitive: true });
    const lengths: number[] = [];
    for (const flag of [true, false]) {
      const body = campusBody(`Flag ${String(flag)}`, { secret_flag: flag });
      const stored = (await storedValues(fx, campusOf(await cci.create(body).expect(201)).id))[
        'secret_flag'
      ];
      expect(await openedValue(fx, fx.cci, stored)).toBe(flag);
      lengths.push(String(stored).length);
    }
    expect(lengths[0]).toBe(lengths[1]);
  });

  /** The bodies of a read, the list, a rename and a write of custom values of the campus, as text. */
  async function responsesAbout(id: string): Promise<string[]> {
    const responses = [
      await cci.get(id).expect(200),
      await cci.list().expect(200),
      await cci.update(id, { name: `Renamed ${id}` }).expect(200),
      await cci.update(id, { customValues: { motto: `changed ${id}` } }).expect(200),
    ];
    return responses.map((response) => JSON.stringify(bodyOf(response)));
  }

  it('never returns the ciphertext of a sensitive field after the field is archived', async () => {
    const id = await defineField(fx, fx.cci, {
      key: 'old_secret',
      dataType: 'text',
      sensitive: true,
    });
    const made = campusOf(
      await cci
        .create(campusBody('Old secret', { old_secret: GOVERNMENT_ID, motto: 'm' }))
        .expect(201),
    );
    const ciphertext = String((await storedValues(fx, made.id))['old_secret']);
    expect(ciphertext).toMatch(CIPHERTEXT_FORMAT);
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .updateTable('platform.custom_field_definition')
        .set({ archived_at: new Date() })
        .where('id', '=', id)
        .execute(),
    );
    for (const text of await responsesAbout(made.id)) {
      expect(text).toContain(made.id);
      expect(text).not.toContain('old_secret');
      expect(text).not.toContain(ciphertext);
    }
    expect((await storedValues(fx, made.id))['old_secret']).toBe(ciphertext);
  });

  it('never returns a stored key that has no definition', async () => {
    const made = campusOf(await cci.create(campusBody('Stray', { motto: 'm' })).expect(201));
    const stray = { motto: 'm', stray_key: 'stray value' };
    await fx.superuserTenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .updateTable('platform.campus')
        .set({ custom_values: JSON.stringify(stray) })
        .where('id', '=', made.id)
        .execute(),
    );
    for (const text of await responsesAbout(made.id)) {
      expect(text).toContain(made.id);
      expect(text).not.toContain('stray_key');
      expect(text).not.toContain('stray value');
    }
    expect((await storedValues(fx, made.id))['stray_key']).toBe('stray value');
  });
});
