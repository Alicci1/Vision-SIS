// The campus routes under /api/v1/campuses: list, read, create, change and archive, each needing
// platform.campus.manage institution-wide. A campus carries the school's custom values, checked against the live
// definitions on every write. Nothing is deleted. Filtering by a custom value: campuses-filter.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, errorSummary, signedInWith, UNKNOWN_ID } from './helpers/access';
import { bodyOf } from './helpers/app';
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, OAK_HOST, startAuthFixture, type AuthFixture } from './helpers/auth';
import {
  campusApi,
  campusBody,
  campusesOf,
  campusOf,
  CAMPUSES_PATH,
  defineField,
  openedValue,
  optionsOf,
  storedValues,
  type CampusApi,
} from './helpers/custom-fields';
import { CIPHERTEXT_FORMAT } from './helpers/crypto-values';
import { query } from './helpers/db';
import { ctxFor } from './helpers/tenancy';

const MANAGE = 'platform.campus.manage';
const NOT_FOUND = { error: 'not_found', message: 'No such campus at this institution.' };

describe('the campus routes', () => {
  let fx: AuthFixture;
  let cci: CampusApi;
  let cciActor: string;
  let oak: CampusApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const member = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE],
    });
    cci = campusApi(fx.api, CCI_HOST, member.cookie);
    cciActor = `account:${member.account.id}`;
    const oakMember = await signedInWith(fx, {
      institution: fx.oak,
      host: OAK_HOST,
      permissions: [MANAGE],
    });
    oak = campusApi(fx.api, OAK_HOST, oakMember.cookie);
    await defineField(fx, fx.cci, { key: 'motto', dataType: 'text' });
    await defineField(fx, fx.cci, { key: 'seats', dataType: 'number' });
    await defineField(fx, fx.cci, {
      key: 'zone',
      dataType: 'choice',
      options: optionsOf('n', 's'),
    });
    await defineField(fx, fx.cci, { key: 'secret_note', dataType: 'text', sensitive: true });
    await defineField(fx, fx.oak, { key: 'code', dataType: 'text', required: true });
  });

  afterAll(async () => {
    await fx.close();
  });

  it('creates a campus with its time zone in canonical form and records it under the caller', async () => {
    const response = await cci.create({ name: 'Café Campus', timeZone: 'US/Pacific' }).expect(201);
    const campus = campusOf(response);
    expect(campus).toEqual({
      id: campus.id,
      name: 'Café Campus',
      timeZone: 'America/Los_Angeles',
      customValues: {},
    });
    expect(campusOf(await cci.get(campus.id).expect(200))).toEqual(campus);
    const [entry] = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.campus',
      campus.id,
    );
    expect(entry).toMatchObject({ action: 'insert', actor: cciActor });
  });

  it('refuses a bad name, time zone or property with the fields named', async () => {
    const bad: [object, string][] = [
      [{ name: '   ' }, 'name'],
      [{ name: '' }, 'name'],
      [{ name: 'x'.repeat(201) }, 'name'],
      [{ name: 'zero​width' }, 'name'],
      [{ name: 7 }, 'name'],
      [{ timeZone: 'EST' }, 'timeZone'],
      [{ timeZone: 'Nowhere/City' }, 'timeZone'],
      [{ timeZone: '+05:00' }, 'timeZone'],
      [{ timeZone: undefined }, 'timeZone'],
      [{ customValues: 'x' }, 'customValues'],
      [{ customValues: [] }, 'customValues'],
      [{ id: UNKNOWN_ID }, 'id'],
    ];
    for (const [change, field] of bad) {
      const response = await cci.create({ ...campusBody('Valid'), ...change }).expect(400);
      expect(errorSummary(response), JSON.stringify(change)).toEqual({
        error: 'validation_failed',
        fields: [field],
      });
    }
  });

  it('saves custom values and returns them on create, read and list', async () => {
    const made = campusOf(
      await cci.create(campusBody('Values', { motto: 'Café', seats: 40, zone: 'n' })).expect(201),
    );
    expect(made.customValues).toEqual({ motto: 'Café', seats: 40, zone: 'n' });
    expect(campusOf(await cci.get(made.id).expect(200)).customValues).toEqual(made.customValues);
    expect(campusesOf(await cci.list().expect(200)).find((c) => c.id === made.id)).toEqual(made);
  });

  it('refuses bad custom values with one reason per key, prefixed customValues., and writes nothing', async () => {
    const before = campusesOf(await cci.list().expect(200)).length;
    const response = await cci
      .create(campusBody('Bad values', { seats: 'many', zone: 'w', nope: 1, motto: null }))
      .expect(400);
    const error = errorOf(response);
    expect(error.error).toBe('validation_failed');
    expect(error.fields).toEqual({
      'customValues.seats': 'wrong_type',
      'customValues.zone': 'not_an_option',
      'customValues.nope': 'unknown_field',
    });
    expect(campusesOf(await cci.list().expect(200))).toHaveLength(before);
  });

  it('applies a required field of the school, and only of that school', async () => {
    expect(errorOf(await oak.create(campusBody('No code')).expect(400)).fields).toEqual({
      'customValues.code': 'required',
    });
    expect(errorOf(await oak.create(campusBody('Empty', { code: '' })).expect(400)).fields).toEqual(
      { 'customValues.code': 'required' },
    );
    const made = campusOf(await oak.create(campusBody('Coded', { code: 'A1' })).expect(201));
    expect(made.customValues).toEqual({ code: 'A1' });
    await oak.update(made.id, { customValues: { code: null } }).expect(400);
    await oak.update(made.id, { name: 'Renamed' }).expect(200);
    // Only a value of a sensitive field needs the school's data key: none was made for these writes.
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select count(*)::int as n from platform.institution_key where institution_id = $1',
      [fx.oak.id],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('writes nothing, and logs nothing, for an update that changes nothing', async () => {
    const made = campusOf(
      await cci.create(campusBody('Same', { motto: 'm', seats: 100, zone: 'n' })).expect(201),
    );
    for (const body of [
      { customValues: {} },
      { customValues: { seats: 100 } },
      { name: 'Same' },
      { name: 'Same', timeZone: 'US/Pacific', customValues: { zone: 'n', seats: 1e2 } },
    ]) {
      expect(campusOf(await cci.update(made.id, body).expect(200)), JSON.stringify(body)).toEqual(
        made,
      );
    }
    const entries = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, 'platform.campus', made.id);
    expect(entries.map((entry) => entry.action)).toEqual(['insert']);
  });

  it('changes name, time zone and custom values; a value left out stays and null clears it', async () => {
    const made = campusOf(
      await cci.create(campusBody('Before', { motto: 'one', seats: 5 })).expect(201),
    );
    const renamed = campusOf(
      await cci.update(made.id, { name: 'After', timeZone: 'Europe/London' }).expect(200),
    );
    expect(renamed).toEqual({ ...made, name: 'After', timeZone: 'Europe/London' });
    const merged = campusOf(
      await cci.update(made.id, { customValues: { seats: 9, zone: 's' } }).expect(200),
    );
    expect(merged.customValues).toEqual({ motto: 'one', seats: 9, zone: 's' });
    const cleared = campusOf(
      await cci.update(made.id, { customValues: { motto: null } }).expect(200),
    );
    expect(cleared.customValues).toEqual({ seats: 9, zone: 's' });
    const response = await cci
      .update(made.id, { customValues: { seats: 'x', nope: 1 } })
      .expect(400);
    expect(errorOf(response).fields).toEqual({
      'customValues.seats': 'wrong_type',
      'customValues.nope': 'unknown_field',
    });
    expect(campusOf(await cci.get(made.id).expect(200)).customValues).toEqual(cleared.customValues);
    await cci.update(made.id, { name: '' }).expect(400);
    await cci.update(made.id, { timeZone: 'EST' }).expect(400);
    const entries = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, 'platform.campus', made.id);
    expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
      ['insert', cciActor],
      ['update', cciActor],
      ['update', cciActor],
      ['update', cciActor],
    ]);
  });

  it('keeps the stored values of an archived field untouched, still returns them, and refuses to write them', async () => {
    const key = 'retired';
    const id = await defineField(fx, fx.cci, { key, dataType: 'text' });
    const made = campusOf(
      await cci.create(campusBody('Keeps', { retired: 'old value', motto: 'm' })).expect(201),
    );
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .updateTable('platform.custom_field_definition')
        .set({ archived_at: new Date() })
        .where('id', '=', id)
        .execute(),
    );
    expect(campusOf(await cci.get(made.id).expect(200)).customValues).toEqual({
      retired: 'old value',
      motto: 'm',
    });
    const updated = campusOf(
      await cci.update(made.id, { customValues: { motto: null } }).expect(200),
    );
    expect(updated.customValues).toEqual({ retired: 'old value' });
    expect(await storedValues(fx, made.id)).toEqual({ retired: 'old value' });
    const response = await cci.update(made.id, { customValues: { retired: 'new' } }).expect(400);
    expect(errorOf(response).fields).toEqual({ 'customValues.retired': 'unknown_field' });
    expect((await storedValues(fx, made.id))['retired']).toBe('old value');
    expect(
      errorSummary(await cci.create(campusBody('New', { retired: 'x' })).expect(400)).fields,
    ).toEqual(['customValues.retired']);
  });

  it('answers not_an_option on the next write of custom values for a stored value that is no longer an option', async () => {
    const id = await defineField(fx, fx.cci, {
      key: 'wing',
      dataType: 'choice',
      options: optionsOf('a', 'b'),
    });
    const made = campusOf(await cci.create(campusBody('Wings', { wing: 'b' })).expect(201));
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .updateTable('platform.custom_field_definition')
        .set({ options: JSON.stringify(optionsOf('a')) })
        .where('id', '=', id)
        .execute(),
    );
    expect(campusOf(await cci.get(made.id).expect(200)).customValues['wing']).toBe('b');
    // Only a write of custom values checks them, so the campus can still be renamed meanwhile.
    await cci.update(made.id, { name: 'Renamed' }).expect(200);
    const response = await cci.update(made.id, { customValues: { motto: 'm' } }).expect(400);
    expect(errorOf(response).fields).toEqual({ 'customValues.wing': 'not_an_option' });
    await cci.update(made.id, { customValues: { wing: 'a' } }).expect(200);
  });

  it('stores sensitive values encrypted but never returns them, and never lets them be filtered on', async () => {
    const made = campusOf(
      await cci.create(campusBody('Quiet', { secret_note: 'hush', motto: 'm' })).expect(201),
    );
    expect(made.customValues).toEqual({ motto: 'm' });
    const stored = await storedValues(fx, made.id);
    expect(Object.keys(stored).sort()).toEqual(['motto', 'secret_note']);
    expect(stored['motto']).toBe('m');
    expect(stored['secret_note']).toMatch(CIPHERTEXT_FORMAT);
    expect(await openedValue(fx, fx.cci, stored['secret_note'])).toBe('hush');
    const listed = campusesOf(await cci.list().expect(200)).find((c) => c.id === made.id);
    expect(listed?.customValues).toEqual({ motto: 'm' });
    const read = await cci.get(made.id).expect(200);
    const written = await cci.update(made.id, { name: 'Quieter' }).expect(200);
    const body = JSON.stringify([bodyOf(read), bodyOf(written)]);
    expect(body).not.toContain('hush');
    expect(body).not.toContain('secret_note');
    expect(body).not.toContain(String(stored['secret_note']));
    // An update that does not mention the field leaves its ciphertext, and writing it again replaces it, unseen.
    expect((await storedValues(fx, made.id))['secret_note']).toBe(stored['secret_note']);
    await cci.update(made.id, { customValues: { secret_note: 'new' } }).expect(200);
    const replaced = (await storedValues(fx, made.id))['secret_note'];
    expect(replaced).toMatch(CIPHERTEXT_FORMAT);
    expect(await openedValue(fx, fx.cci, replaced)).toBe('new');
    await cci.list('?customKey=secret_note&customValue=new').expect(400);
  });

  it('archives a campus, keeps its row, and refuses to read, change or archive it afterwards', async () => {
    const made = campusOf(await cci.create(campusBody('Closing')).expect(201));
    await cci.archive(made.id).expect(204);
    expect(campusesOf(await cci.list().expect(200)).map((c) => c.id)).not.toContain(made.id);
    expect(errorOf(await cci.get(made.id).expect(404))).toEqual(NOT_FOUND);
    expect(errorOf(await cci.update(made.id, { name: 'Open' }).expect(404))).toEqual(NOT_FOUND);
    expect(errorOf(await cci.archive(made.id).expect(404))).toEqual(NOT_FOUND);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select archived_at is not null as a from platform.campus where id = $1',
      [made.id],
    );
    expect(rows).toEqual([{ a: true }]);
    await fx.api.delete(`${CAMPUSES_PATH}/${made.id}`).set('Host', CCI_HOST).expect(404);
  });
});
