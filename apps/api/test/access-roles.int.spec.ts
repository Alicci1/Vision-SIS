// The role routes under /api/v1/roles: list, create (blank or as a copy), rename, change whether MFA is required, replace
// the keys, and archive. Each needs platform.role.manage institution-wide. Nothing is deleted: a removed key and an
// archived role stay as archived rows, and there is no DELETE route. An id that is unknown or another school's is 404.
// Assignments: access-assignments.int.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyOf } from './helpers/app';
import {
  createRole,
  errorOf,
  errorSummary,
  FORBIDDEN,
  membershipIdOf,
  roleApi,
  roleListSchema,
  roleOf,
  ROLES_PATH,
  signedInWith,
  uniqueRoleName,
  UNKNOWN_ID,
  type RoleApi,
} from './helpers/access';
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, createMember, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';

const NOT_FOUND = 'not_found';
const keyRowsSchema = z.array(z.object({ key: z.string(), archived: z.boolean() }));

describe('the role routes', () => {
  let fx: AuthFixture;
  let manager: RoleApi;
  let managerActor: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    manager = roleApi(fx.api, CCI_HOST, signedIn.cookie);
    managerActor = `account:${signedIn.account.id}`;
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Every key row of the role, archived or not, read as the superuser. */
  async function keyRows(roleId: string): Promise<z.infer<typeof keyRowsSchema>> {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select permission_key as key, archived_at is not null as archived
       from platform.role_permission where role_id = $1 order by created_at, permission_key`,
      [roleId],
    );
    return keyRowsSchema.parse(rows);
  }

  async function listedRoles(): Promise<z.infer<typeof roleListSchema>['roles']> {
    return roleListSchema.parse(bodyOf(await manager.list().expect(200))).roles;
  }

  it('lists the live roles of the school only, each with its live keys in order', async () => {
    const name = uniqueRoleName();
    const roleId = await createRole(fx, fx.cci, {
      name,
      permissions: ['platform.file.write', 'platform.audit.read'],
    });
    await createRole(fx, fx.oak, { name: 'Oak only' });
    const roles = await listedRoles();
    expect(roles).toContainEqual({
      id: roleId,
      name,
      requiresMfa: false,
      permissions: ['platform.audit.read', 'platform.file.write'],
    });
    expect(roles.map((role) => role.name)).not.toContain('Oak only');
  });

  it('creates a blank role, recorded under the caller', async () => {
    const response = await manager
      .create({ name: 'Front desk', requiresMfa: true, permissions: ['platform.file.read'] })
      .expect(201);
    const role = roleOf(response);
    expect(role).toEqual({
      id: role.id,
      name: 'Front desk',
      requiresMfa: true,
      permissions: ['platform.file.read'],
    });
    const changes = await loggedChanges(fx.testDb.adminUrl, TENANT_LOG, 'platform.role', role.id);
    expect(changes.map((change) => [change.action, change.actor])).toEqual([
      ['insert', managerActor],
    ]);
  });

  it.each([
    ['no requiresMfa', { name: 'Half', permissions: [] }, 'requiresMfa'],
    ['no permissions', { name: 'Half', requiresMfa: false }, 'permissions'],
    ['a blank name', { name: '  ', requiresMfa: false, permissions: [] }, 'name'],
    [
      'a copy with keys',
      { name: 'Both', copyFromRoleId: UNKNOWN_ID, permissions: [] },
      'copyFromRoleId',
    ],
    [
      'a copy with requiresMfa',
      { name: 'Both', copyFromRoleId: UNKNOWN_ID, requiresMfa: true },
      'copyFromRoleId',
    ],
    ['a copy of a bad id', { name: 'Copy', copyFromRoleId: 'not-a-uuid' }, 'copyFromRoleId'],
    [
      'an unknown property',
      { name: 'Odd', requiresMfa: false, permissions: [], colour: 'red' },
      'colour',
    ],
  ])('refuses a create with %s with 400', async (_label, body, field) => {
    const error = errorOf(await manager.create(body).expect(400));
    expect(error.error).toBe('validation_failed');
    expect(Object.keys(error.fields ?? {})).toContain(field);
  });

  it('refuses a second live role with the same name with 409, and frees the name once archived', async () => {
    const name = uniqueRoleName();
    const first = roleOf(
      await manager.create({ name, requiresMfa: false, permissions: [] }).expect(201),
    );
    const taken = await manager.create({ name, requiresMfa: false, permissions: [] }).expect(409);
    expect(errorSummary(taken)).toEqual({ error: 'role_name_taken', fields: ['name'] });
    const other = roleOf(
      await manager.create({ name: uniqueRoleName(), requiresMfa: false, permissions: [] }),
    );
    await manager.update(other.id, { name }).expect(409);
    await manager.archive(first.id).expect(204);
    await manager.create({ name, requiresMfa: false, permissions: [] }).expect(201);
  });

  it('copies a role of the school, and answers 404 for one of another school, unknown or archived', async () => {
    const sourceId = await createRole(fx, fx.cci, {
      requiresMfa: true,
      permissions: ['platform.audit.read'],
    });
    const copy = roleOf(
      await manager.create({ name: uniqueRoleName(), copyFromRoleId: sourceId }).expect(201),
    );
    expect(copy).toMatchObject({ requiresMfa: true, permissions: ['platform.audit.read'] });
    const oakRoleId = await createRole(fx, fx.oak, { permissions: ['platform.role.manage'] });
    const archivedId = await createRole(fx, fx.cci);
    await manager.archive(archivedId).expect(204);
    for (const copyFromRoleId of [oakRoleId, UNKNOWN_ID, archivedId]) {
      const refused = await manager.create({ name: uniqueRoleName(), copyFromRoleId }).expect(404);
      expect(errorSummary(refused)).toEqual({ error: NOT_FOUND, fields: ['copyFromRoleId'] });
    }
  });

  it('renames a role and changes whether it requires MFA', async () => {
    const roleId = await createRole(fx, fx.cci, { permissions: ['platform.file.read'] });
    const name = uniqueRoleName('Renamed');
    expect(roleOf(await manager.update(roleId, { name }).expect(200))).toEqual({
      id: roleId,
      name,
      requiresMfa: false,
      permissions: ['platform.file.read'],
    });
    expect(roleOf(await manager.update(roleId, { requiresMfa: true }).expect(200))).toMatchObject({
      name,
      requiresMfa: true,
    });
    const error = errorOf(await manager.update(roleId, { requiresMfa: 'yes' }).expect(400));
    expect(Object.keys(error.fields ?? {})).toEqual(['requiresMfa']);
  });

  it('replaces the keys by archiving the removed ones and adding the new ones, deleting nothing', async () => {
    const roleId = await createRole(fx, fx.cci, {
      permissions: ['platform.audit.read', 'platform.file.read'],
    });
    const replaced = roleOf(
      await manager
        .setPermissions(roleId, {
          permissions: ['platform.file.write', 'platform.file.read', 'platform.file.write'],
        })
        .expect(200),
    );
    expect(replaced.permissions).toEqual(['platform.file.read', 'platform.file.write']);
    await manager.setPermissions(roleId, { permissions: ['platform.audit.read'] }).expect(200);
    expect(await keyRows(roleId)).toEqual([
      { key: 'platform.audit.read', archived: true },
      { key: 'platform.file.read', archived: true },
      { key: 'platform.file.write', archived: true },
      { key: 'platform.audit.read', archived: false },
    ]);
    const listed = (await listedRoles()).find((role) => role.id === roleId);
    expect(listed?.permissions).toEqual(['platform.audit.read']);
  });

  it('archives a role: gone from the list and from every route, the row kept', async () => {
    const roleId = await createRole(fx, fx.cci);
    await manager.archive(roleId).expect(204);
    expect((await listedRoles()).map((role) => role.id)).not.toContain(roleId);
    await manager.archive(roleId).expect(404);
    await manager.update(roleId, { name: uniqueRoleName() }).expect(404);
    await manager.setPermissions(roleId, { permissions: [] }).expect(404);
    await manager.assignments(roleId).expect(404);
    const membershipId = await membershipIdOf(fx, await createMember(fx, [fx.cci]), fx.cci);
    const assigned = await manager
      .assign(roleId, { membershipId, scope: { type: 'institution' } })
      .expect(404);
    // The role's not_found, not the member's: that one points at membershipId.
    expect(errorSummary(assigned)).toEqual({ error: NOT_FOUND, fields: [] });
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select archived_at is not null as archived from platform.role where id = $1',
      [roleId],
    );
    expect(rows).toEqual([{ archived: true }]);
  });

  it('answers 404 for an unknown role or one of another school, on every route', async () => {
    const oakRoleId = await createRole(fx, fx.oak);
    for (const id of [UNKNOWN_ID, oakRoleId]) {
      await manager.update(id, { name: uniqueRoleName() }).expect(404);
      await manager.setPermissions(id, { permissions: [] }).expect(404);
      await manager.archive(id).expect(404);
      await manager.assignments(id).expect(404);
      await manager.archiveAssignment(id, UNKNOWN_ID).expect(404);
      const error = errorOf(
        await manager.assign(id, { membershipId: UNKNOWN_ID, scope: { type: 'institution' } }),
      );
      expect(error.error).toBe(NOT_FOUND);
    }
  });

  it('answers 400 for an id that is not a UUID, on every route', async () => {
    const roleId = await createRole(fx, fx.cci);
    const responses = [
      manager.update('42', { name: uniqueRoleName() }),
      manager.setPermissions('42', { permissions: [] }),
      manager.archive('42'),
      manager.assignments('42'),
      manager.assign('42', { membershipId: UNKNOWN_ID, scope: { type: 'institution' } }),
      manager.archiveAssignment('42', UNKNOWN_ID),
      manager.archiveAssignment(roleId, 'not-a-uuid'),
    ];
    for (const response of responses) {
      const error = errorOf(await response.expect(400));
      expect(error.error).toBe('validation_failed');
    }
  });

  it('has no DELETE route', async () => {
    const roleId = await createRole(fx, fx.cci);
    await fx.api
      .delete(`${ROLES_PATH}/${roleId}`)
      .set('Host', CCI_HOST)
      .expect(404)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({ error: NOT_FOUND, message: 'Not Found' });
      });
  });

  it('answers 403 on every route to a caller without platform.role.manage', async () => {
    const { cookie } = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.institution.manage', 'platform.audit.read'],
    });
    const outsider = roleApi(fx.api, CCI_HOST, cookie);
    const roleId = await createRole(fx, fx.cci);
    const responses = [
      outsider.list(),
      outsider.create({ name: uniqueRoleName(), requiresMfa: false, permissions: [] }),
      outsider.update(roleId, { name: uniqueRoleName() }),
      outsider.setPermissions(roleId, { permissions: ['platform.role.manage'] }),
      outsider.archive(roleId),
      outsider.assignments(roleId),
      outsider.assign(roleId, { membershipId: UNKNOWN_ID, scope: { type: 'institution' } }),
      outsider.archiveAssignment(roleId, UNKNOWN_ID),
      // Refused before the request is read: a bad id gets the same 403.
      outsider.update('42', { name: '' }),
    ];
    for (const response of responses) {
      await response.expect(403).expect((r) => {
        expect(bodyOf(r)).toEqual(FORBIDDEN);
      });
    }
  });
});
