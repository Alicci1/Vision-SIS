// Who may use the custom field routes and which definitions they reach: an id that is unknown or another school's is
// 404 and a bad id 400; there is no DELETE route; and a caller without platform.custom_field.manage institution-wide,
// or without a session, or a manager of another school, is refused. The routes: custom-fields-routes.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRole,
  createRole,
  errorOf,
  FORBIDDEN,
  memberWith,
  signedInWith,
  UNKNOWN_ID,
} from './helpers/access';
import { bodyOf } from './helpers/app';
import { CCI_HOST, OAK_HOST, signIn, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import {
  CUSTOM_FIELDS_PATH,
  defineField,
  definitionListSchema,
  definitionOf,
  fieldApi,
  type FieldApi,
} from './helpers/custom-fields';
import { UNAUTHORIZED } from './helpers/operator';

const MANAGE = 'platform.custom_field.manage';
const NOT_FOUND = { error: 'not_found', message: 'No such custom field at this institution.' };
const HOUSE = { key: 'house', label: 'House', dataType: 'text', required: false, sensitive: false };

describe('who reaches the custom field routes', () => {
  let fx: AuthFixture;
  let manager: FieldApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE],
    });
    manager = fieldApi(fx.api, CCI_HOST, signedIn.cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  it('answers 404 for an unknown id or another school’s, and 400 for an id that is not a UUID', async () => {
    const oaks = await defineField(fx, fx.oak, { key: 'oak_field', dataType: 'text' });
    for (const id of [UNKNOWN_ID, oaks]) {
      expect(errorOf(await manager.update(id, { label: 'X' }).expect(404))).toEqual(NOT_FOUND);
      expect(errorOf(await manager.archive(id).expect(404))).toEqual(NOT_FOUND);
    }
    await manager.update('not-a-uuid', { label: 'X' }).expect(400);
    await manager.archive('not-a-uuid').expect(400);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select label from platform.custom_field_definition where id = $1',
      [oaks],
    );
    expect(rows).toEqual([{ label: 'Field oak_field' }]);
  });

  it('has no DELETE route', async () => {
    const id = definitionOf(
      await manager.create({ entityType: 'campus', ...HOUSE, key: 'keeper' }).expect(201),
    ).id;
    await fx.api.delete(`${CUSTOM_FIELDS_PATH}/${id}`).set('Host', CCI_HOST).expect(404);
  });

  it('refuses a caller without the key, with only a campus scope, and without a session', async () => {
    const other = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.campus.manage'],
    });
    const withoutKey = fieldApi(fx.api, CCI_HOST, other.cookie);
    const campus = await fx.tenantDb.run(
      { institutionId: fx.cci.id, accountId: null, actor: 'system:test' },
      async (trx) =>
        trx
          .insertInto('platform.campus')
          .values({ institution_id: fx.cci.id, name: 'Scoped', time_zone: 'UTC' })
          .returning('id')
          .executeTakeFirstOrThrow(),
    );
    const scoped = await memberWith(fx, fx.cci, []);
    await assignRole(fx, {
      institution: fx.cci,
      account: scoped,
      roleId: await createRole(fx, fx.cci, { permissions: [MANAGE] }),
      scope: { type: 'campus', campusId: campus.id },
    });
    const campusOnly = fieldApi(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, scoped));
    for (const api of [withoutKey, campusOnly]) {
      expect(errorOf(await api.list().expect(403))).toEqual(FORBIDDEN);
      expect(
        errorOf(await api.create({ entityType: 'campus', ...HOUSE, key: 'nope' }).expect(403)),
      ).toEqual(FORBIDDEN);
      expect(errorOf(await api.update(UNKNOWN_ID, { label: 'X' }).expect(403))).toEqual(FORBIDDEN);
      expect(errorOf(await api.archive(UNKNOWN_ID).expect(403))).toEqual(FORBIDDEN);
    }
    const anonymous = fieldApi(fx.api, CCI_HOST, '');
    expect(errorOf(await anonymous.list().expect(401))).toEqual(UNAUTHORIZED);
    expect(errorOf(await anonymous.create({ entityType: 'campus', ...HOUSE }).expect(401))).toEqual(
      UNAUTHORIZED,
    );
  });

  it('does not let a manager of another school reach this school’s definitions', async () => {
    await defineField(fx, fx.cci, { key: 'house', dataType: 'text' });
    const oakManager = await signedInWith(fx, {
      institution: fx.oak,
      host: OAK_HOST,
      permissions: [MANAGE],
    });
    const oaks = fieldApi(fx.api, OAK_HOST, oakManager.cookie);
    const keys = definitionListSchema
      .parse(bodyOf(await oaks.list().expect(200)))
      .definitions.map((d) => d.key);
    expect(keys).not.toContain('house');
  });
});
