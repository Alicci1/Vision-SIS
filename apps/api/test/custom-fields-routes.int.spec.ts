// The definition routes under /api/v1/custom-fields: list the live definitions of an entity type, create, change and
// archive. Each needs platform.custom_field.manage institution-wide. Nothing is deleted, and a key is never reused, so a
// stored value never changes meaning; nor does sensitive change, so a value stays encrypted or plain as it was written.
// Who reaches the routes, and the 404 for another school's id: custom-fields-access.int.spec.ts.
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, errorSummary, memberWith, signedInWith } from './helpers/access';
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, signIn, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import {
  CUSTOM_FIELDS_PATH,
  defineField,
  definitionListSchema,
  definitionOf,
  fieldApi,
  optionsOf,
  type FieldApi,
} from './helpers/custom-fields';
import { bodyOf } from './helpers/app';

const MANAGE = 'platform.custom_field.manage';
const NOT_FOUND = { error: 'not_found', message: 'No such custom field at this institution.' };
const HOUSE = { key: 'house', label: 'House', dataType: 'text', required: false, sensitive: false };

describe('the custom field routes', () => {
  let fx: AuthFixture;
  let manager: FieldApi;
  let managerActor: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE],
    });
    manager = fieldApi(fx.api, CCI_HOST, signedIn.cookie);
    managerActor = `account:${signedIn.account.id}`;
  });

  afterAll(async () => {
    await fx.close();
  });

  const create = (body: object): Test => manager.create({ entityType: 'campus', ...body });

  async function listedKeys(): Promise<string[]> {
    return definitionListSchema
      .parse(bodyOf(await manager.list().expect(200)))
      .definitions.map((definition) => definition.key);
  }

  it('creates a definition, lists it, and records the creation under the caller', async () => {
    const created = definitionOf(await create(HOUSE).expect(201));
    expect(created).toEqual({
      id: created.id,
      entityType: 'campus',
      key: 'house',
      label: 'House',
      dataType: 'text',
      options: null,
      required: false,
      sensitive: false,
    });
    expect(await listedKeys()).toContain('house');
    const [entry] = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.custom_field_definition',
      created.id,
    );
    expect(entry).toMatchObject({ action: 'insert', actor: managerActor });
  });

  it('creates choice fields with options and refuses them without, or with duplicates', async () => {
    const choice = definitionOf(
      await create({
        ...HOUSE,
        key: 'region',
        dataType: 'choice',
        options: optionsOf('n', 's'),
      }).expect(201),
    );
    expect(choice.options).toEqual(optionsOf('n', 's'));
    const multi = { ...HOUSE, dataType: 'multi_choice' };
    for (const options of [
      undefined,
      [],
      [
        { value: 'a', label: 'A' },
        { value: 'a', label: 'B' },
      ],
      [{ value: 'a' }],
      'a',
    ]) {
      const response = await create({ ...multi, key: 'multi_bad', options }).expect(400);
      expect(errorSummary(response)).toEqual({ error: 'validation_failed', fields: ['options'] });
    }
    const stray = await create({
      ...HOUSE,
      key: 'text_with_options',
      options: optionsOf('a'),
    }).expect(400);
    expect(errorSummary(stray).fields).toEqual(['options']);
  });

  it('refuses a bad entity type, key, label, data type or a missing flag with the fields named', async () => {
    const bad: [object, string][] = [
      [{ entityType: 'student' }, 'entityType'],
      [{ key: 'Bad Key' }, 'key'],
      [{ key: '9lives' }, 'key'],
      [{ key: 'a'.repeat(64) }, 'key'],
      [{ label: '   ' }, 'label'],
      [{ label: 'x'.repeat(201) }, 'label'],
      [{ label: 'zero​width' }, 'label'],
      [{ dataType: 'money' }, 'dataType'],
      [{ required: 'yes' }, 'required'],
      [{ sensitive: undefined }, 'sensitive'],
      [{ unexpected: 1 }, 'unexpected'],
    ];
    for (const [change, field] of bad) {
      const response = await manager
        .create({ entityType: 'campus', ...HOUSE, key: 'fresh_key', ...change })
        .expect(400);
      expect(errorSummary(response), JSON.stringify(change)).toEqual({
        error: 'validation_failed',
        fields: [field],
      });
    }
  });

  it('stores the label in NFC', async () => {
    const made = definitionOf(await create({ ...HOUSE, key: 'accent', label: 'Café' }).expect(201));
    expect(made.label).toBe('Café');
  });

  it('answers 409 custom_field_key_taken for a key in use, and for an archived key too', async () => {
    const taken = await create(HOUSE).expect(409);
    expect(errorSummary(taken)).toEqual({ error: 'custom_field_key_taken', fields: ['key'] });
    const id = definitionOf(await create({ ...HOUSE, key: 'once' }).expect(201)).id;
    await manager.archive(id).expect(204);
    expect(errorSummary(await create({ ...HOUSE, key: 'once' }).expect(409)).error).toBe(
      'custom_field_key_taken',
    );
  });

  it('lists the live definitions in key order, never archived ones or another school’s', async () => {
    const archived = await defineField(fx, fx.cci, {
      key: 'gone',
      dataType: 'text',
      archived: true,
    });
    await defineField(fx, fx.oak, { key: 'oaks_only', dataType: 'text' });
    const keys = await listedKeys();
    expect(keys).not.toContain('gone');
    expect(keys).not.toContain('oaks_only');
    expect(keys).toEqual([...keys].sort());
    expect(archived).toBeTruthy();
    await manager.list('student').expect(400);
    await fx.api
      .get(CUSTOM_FIELDS_PATH)
      .set('Host', CCI_HOST)
      .set('Cookie', await cookieOf())
      .expect(400);
  });

  async function cookieOf(): Promise<string> {
    const account = await memberWith(fx, fx.cci, [MANAGE]);
    return signIn(fx.api, CCI_HOST, account);
  }

  it('changes label, required and options, and nothing else', async () => {
    const id = definitionOf(
      await create({ ...HOUSE, key: 'wing', dataType: 'choice', options: optionsOf('a') }).expect(
        201,
      ),
    ).id;
    const changed = definitionOf(
      await manager
        .update(id, { label: 'Wing', required: true, options: optionsOf('a', 'b') })
        .expect(200),
    );
    expect(changed).toMatchObject({
      key: 'wing',
      label: 'Wing',
      required: true,
      sensitive: false,
      dataType: 'choice',
    });
    expect(changed.options).toEqual(optionsOf('a', 'b'));
    for (const body of [
      { key: 'x' },
      { dataType: 'text' },
      { entityType: 'campus' },
      { options: [] },
      { label: '' },
    ]) {
      await manager.update(id, body).expect(400);
    }
    const text = definitionOf(await create({ ...HOUSE, key: 'plain' }).expect(201)).id;
    expect(
      errorSummary(await manager.update(text, { options: optionsOf('a') }).expect(400)).fields,
    ).toEqual(['options']);
    const entries = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.custom_field_definition',
      id,
    );
    expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
      ['insert', managerActor],
      ['update', managerActor],
    ]);
  });

  it('writes nothing, and logs nothing, for a change to what the field already is', async () => {
    const body = { ...HOUSE, key: 'same', dataType: 'choice', options: optionsOf('a', 'b') };
    const made = definitionOf(await create(body).expect(201));
    for (const change of [
      {},
      { label: 'House' },
      { required: false, options: optionsOf('a', 'b') },
    ]) {
      expect(definitionOf(await manager.update(made.id, change).expect(200))).toEqual(made);
    }
    const entries = await loggedChanges(
      fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.custom_field_definition',
      made.id,
    );
    expect(entries.map((entry) => entry.action)).toEqual(['insert']);
  });

  it('refuses to change sensitive, which is fixed when the field is made, and writes nothing', async () => {
    const secret = definitionOf(
      await create({ ...HOUSE, key: 'pin', sensitive: true }).expect(201),
    );
    const shown = definitionOf(await create({ ...HOUSE, key: 'shown' }).expect(201));
    for (const [id, sensitive] of [
      [secret.id, false],
      [shown.id, true],
    ] as const) {
      for (const body of [{ sensitive }, { label: 'Renamed', sensitive }]) {
        const response = await manager.update(id, body).expect(400);
        expect(errorSummary(response), JSON.stringify(body)).toEqual({
          error: 'validation_failed',
          fields: ['sensitive'],
        });
      }
      const entries = await loggedChanges(
        fx.testDb.adminUrl,
        TENANT_LOG,
        'platform.custom_field_definition',
        id,
      );
      expect(entries.map((entry) => entry.action)).toEqual(['insert']);
    }
    const listed = definitionListSchema.parse(bodyOf(await manager.list().expect(200))).definitions;
    expect(listed.find((definition) => definition.id === secret.id)).toEqual(secret);
    expect(listed.find((definition) => definition.id === shown.id)).toEqual(shown);
  });

  it('archives a definition and keeps the row; archived ones cannot be changed or archived again', async () => {
    const id = definitionOf(await create({ ...HOUSE, key: 'old' }).expect(201)).id;
    await manager.archive(id).expect(204);
    expect(await listedKeys()).not.toContain('old');
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select archived_at is not null as a from platform.custom_field_definition where id = $1',
      [id],
    );
    expect(rows).toEqual([{ a: true }]);
    expect(errorOf(await manager.update(id, { label: 'Again' }).expect(404))).toEqual(NOT_FOUND);
    expect(errorOf(await manager.archive(id).expect(404))).toEqual(NOT_FOUND);
  });
});
