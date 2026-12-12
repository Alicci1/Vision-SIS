// Who may use the campus routes and which campuses they reach: an id that is unknown or another school's is 404 and a
// bad id 400; a caller without platform.campus.manage institution-wide, or without a session, is refused; and an operator
// under a support grant holds the key, with its writes recorded under operator:<id>. The routes: campuses.int.spec.ts.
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
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, signIn, startAuthFixture, type AuthFixture } from './helpers/auth';
import {
  campusApi,
  campusBody,
  campusesOf,
  campusOf,
  defineField,
  type CampusApi,
} from './helpers/custom-fields';
import { query } from './helpers/db';
import {
  createOperator,
  giveGrant,
  grantApi,
  signInOperator,
  UNAUTHORIZED,
} from './helpers/operator';
import { createCampus, ctxFor } from './helpers/tenancy';

const MANAGE = 'platform.campus.manage';
const NOT_FOUND = { error: 'not_found', message: 'No such campus at this institution.' };

describe('who reaches the campus routes', () => {
  let fx: AuthFixture;
  let cci: CampusApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const member = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: [MANAGE],
    });
    cci = campusApi(fx.api, CCI_HOST, member.cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  it('answers 404 for an unknown id or another school’s, and 400 for a bad id', async () => {
    const others = await createCampus(fx.tenantDb, ctxFor(fx.oak), 'Oak Main');
    for (const id of [UNKNOWN_ID, others]) {
      expect(errorOf(await cci.get(id).expect(404))).toEqual(NOT_FOUND);
      expect(errorOf(await cci.update(id, { name: 'X' }).expect(404))).toEqual(NOT_FOUND);
      expect(errorOf(await cci.archive(id).expect(404))).toEqual(NOT_FOUND);
    }
    expect(campusesOf(await cci.list().expect(200)).map((c) => c.id)).not.toContain(others);
    await cci.get('not-a-uuid').expect(400);
    await cci.update('not-a-uuid', { name: 'X' }).expect(400);
    await cci.archive('not-a-uuid').expect(400);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select name from platform.campus where id = $1',
      [others],
    );
    expect(rows).toEqual([{ name: 'Oak Main' }]);
  });

  it('refuses a caller without the key, with only a campus scope, and without a session', async () => {
    const nokey = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    const home = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'Home');
    const scoped = await memberWith(fx, fx.cci, []);
    await assignRole(fx, {
      institution: fx.cci,
      account: scoped,
      roleId: await createRole(fx, fx.cci, { permissions: [MANAGE] }),
      scope: { type: 'campus', campusId: home },
    });
    const apis = [
      campusApi(fx.api, CCI_HOST, nokey.cookie),
      campusApi(fx.api, CCI_HOST, await signIn(fx.api, CCI_HOST, scoped)),
    ];
    for (const api of apis) {
      expect(errorOf(await api.list().expect(403))).toEqual(FORBIDDEN);
      expect(errorOf(await api.get(home).expect(403))).toEqual(FORBIDDEN);
      expect(errorOf(await api.create(campusBody('No')).expect(403))).toEqual(FORBIDDEN);
      expect(errorOf(await api.update(home, { name: 'No' }).expect(403))).toEqual(FORBIDDEN);
      expect(errorOf(await api.archive(home).expect(403))).toEqual(FORBIDDEN);
    }
    const anonymous = campusApi(fx.api, CCI_HOST, '');
    expect(errorOf(await anonymous.list().expect(401))).toEqual(UNAUTHORIZED);
    expect(errorOf(await anonymous.create(campusBody('No')).expect(401))).toEqual(UNAUTHORIZED);
  });

  it('lets an operator under a support grant create a campus, recorded under operator:<id>', async () => {
    const admin = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.institution.manage'],
    });
    await defineField(fx, fx.cci, { key: 'motto', dataType: 'text' });
    const operator = await createOperator(fx);
    await giveGrant(grantApi(fx.api, CCI_HOST, admin.cookie), operator, 2);
    const cookie = await signInOperator(fx, CCI_HOST, operator);
    const made = campusOf(
      await campusApi(fx.api, CCI_HOST, cookie)
        .create(campusBody('Support made', { motto: 'm' }))
        .expect(201),
    );
    const entries = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, 'platform.campus', made.id);
    expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
      ['insert', `operator:${operator.id}`],
    ]);
  });
});
