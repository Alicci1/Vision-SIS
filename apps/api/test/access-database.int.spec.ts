// What the database itself refuses the app role on the role tables, whatever the API does. The app names what a new
// row holds and may archive it, and may rename a role and change whether it requires MFA. Nothing else: ids, creation
// times, links, scopes and keys never change once written. A key must have the key format, and a role holds a key
// once while it is live. Links to another school's rows are refused even to the owner: access.int.spec.ts.
import { sql, type RawBuilder } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assignRole, createRole, membershipIdOf } from './helpers/access';
import { createMember, startAuthFixture, type AuthFixture } from './helpers/auth';
import { createCampus, ctxFor } from './helpers/tenancy';

const ROLE_DENIED = /permission denied for table role$/;
const KEY_DENIED = /permission denied for table role_permission$/;
const ASSIGNMENT_DENIED = /permission denied for table role_assignment$/;

describe('the role tables, written as the app role', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Runs the statement as the app role in a transaction of CCI, as the API's own writes run. */
  function asApp(statement: RawBuilder<unknown>): Promise<unknown> {
    return fx.tenantDb.run(ctxFor(fx.cci), (trx) => statement.execute(trx));
  }

  it('refuses every change of an id, a link, a scope or a key, and a malformed or second live key', async () => {
    const ctx = ctxFor(fx.cci);
    const north = await createCampus(fx.tenantDb, ctx, 'North Campus');
    const south = await createCampus(fx.tenantDb, ctx, 'South Campus');
    const ada = await createMember(fx, [fx.cci]);
    const beaMembershipId = await membershipIdOf(fx, await createMember(fx, [fx.cci]), fx.cci);
    const roleId = await createRole(fx, fx.cci, { permissions: ['platform.file.read'] });
    const otherRoleId = await createRole(fx, fx.cci);
    // No key or assignment points at this role, so a change of its id would break no link.
    const bareRoleId = await createRole(fx, fx.cci);
    const assignmentId = await assignRole(fx, {
      institution: fx.cci,
      account: ada,
      roleId,
      scope: { type: 'campus', campusId: north },
    });
    const { id: keyId } = await fx.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.role_permission')
        .select('id')
        .where('role_id', '=', roleId)
        .executeTakeFirstOrThrow(),
    );
    // Each statement would succeed if the app role were allowed it: the values are valid rows of the school.
    const refused: readonly (readonly [RawBuilder<unknown>, RegExp])[] = [
      [
        sql`update platform.role_assignment set scope_type = 'institution', campus_id = null
          where id = ${assignmentId}`,
        ASSIGNMENT_DENIED,
      ],
      [
        sql`update platform.role_assignment set campus_id = ${south} where id = ${assignmentId}`,
        ASSIGNMENT_DENIED,
      ],
      [
        sql`update platform.role_assignment set membership_id = ${beaMembershipId}
          where id = ${assignmentId}`,
        ASSIGNMENT_DENIED,
      ],
      [
        sql`update platform.role_assignment set role_id = ${otherRoleId} where id = ${assignmentId}`,
        ASSIGNMENT_DENIED,
      ],
      [
        sql`update platform.role_permission set permission_key = 'platform.audit.read'
          where id = ${keyId}`,
        KEY_DENIED,
      ],
      [
        sql`update platform.role_permission set role_id = ${otherRoleId} where id = ${keyId}`,
        KEY_DENIED,
      ],
      [sql`update platform.role set id = gen_random_uuid() where id = ${bareRoleId}`, ROLE_DENIED],
      [
        sql`update platform.role set institution_id = ${fx.oak.id} where id = ${bareRoleId}`,
        ROLE_DENIED,
      ],
      [
        sql`insert into platform.role (id, institution_id, name)
          values (gen_random_uuid(), ${fx.cci.id}, 'Chosen id')`,
        ROLE_DENIED,
      ],
      [
        sql`insert into platform.role (institution_id, name, archived_at)
          values (${fx.cci.id}, 'Born archived', now())`,
        ROLE_DENIED,
      ],
      [
        sql`insert into platform.role_permission (institution_id, role_id, permission_key)
          values (${fx.cci.id}, ${roleId}, 'Platform.Role.Manage')`,
        /violates check constraint "role_permission_key_format"/,
      ],
      [
        sql`insert into platform.role_permission (institution_id, role_id, permission_key)
          values (${fx.cci.id}, ${roleId}, 'platform.file.read')`,
        /violates unique constraint "role_permission_unique"/,
      ],
    ];
    for (const [statement, refusal] of refused) {
      await expect(asApp(statement)).rejects.toThrow(refusal);
    }
    // What the app role may do is accepted: archive a key, then hold it again as a new live row.
    await expect(
      asApp(sql`update platform.role_permission set archived_at = now() where id = ${keyId}`),
    ).resolves.toBeDefined();
    await expect(
      asApp(sql`insert into platform.role_permission (institution_id, role_id, permission_key)
        values (${fx.cci.id}, ${roleId}, 'platform.file.read')`),
    ).resolves.toBeDefined();
  });
});
