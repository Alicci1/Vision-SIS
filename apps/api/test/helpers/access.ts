import type { Test } from 'supertest';
import { z } from 'zod';
import type { PermissionKey } from '../../src/platform/access/permissions';
import type { Scope, ScopeType } from '../../src/platform/access/scope';
import { accountActor } from '../../src/platform/actor';
import type { RequestContext } from '../../src/platform/db/types';
import {
  parseCampusId,
  parseDepartmentId,
  parseMembershipId,
  parseProgramId,
  parseRoleAssignmentId,
  parseRoleId,
  type MembershipId,
  type RoleAssignmentId,
  type RoleId,
} from '../../src/platform/ids';
import { bodyOf } from './app';
import { createMember, signIn, type Api, type AuthFixture, type TestAccount } from './auth';
import { ctxFor, type TestInstitution } from './tenancy';

export const ROLES_PATH = '/api/v1/roles';
/** The answer to a signed-in caller who lacks the permission a route needs. */
export const FORBIDDEN = { error: 'forbidden', message: 'You do not have permission to do this.' };
/** The UUID of nothing: no row anywhere has it. */
export const UNKNOWN_ID = '6d2c3b1a-0f4e-4a8b-9c7d-5e6f7a8b9c0d';

export const roleSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  requiresMfa: z.boolean(),
  permissions: z.array(z.string()),
});
export type RoleBody = z.infer<typeof roleSchema>;
export const roleListSchema = z.strictObject({ roles: z.array(roleSchema) });

export const assignmentSchema = z.strictObject({
  id: z.uuid(),
  roleId: z.uuid(),
  membershipId: z.uuid(),
  scope: z.strictObject({
    type: z.enum(['institution', 'campus', 'department', 'program', 'own']),
    id: z.uuid().optional(),
  }),
});
export const assignmentListSchema = z.strictObject({ assignments: z.array(assignmentSchema) });

export const errorSchema = z.strictObject({
  error: z.string(),
  message: z.string(),
  fields: z.record(z.string(), z.string()).optional(),
});

/** A role made directly in the database. */
export interface RoleInput {
  readonly name?: string;
  readonly requiresMfa?: boolean;
  readonly permissions?: readonly PermissionKey[];
}

/** An assignment's scope, as the helpers write it. */
export type ScopeInput =
  | { readonly type: 'institution' }
  | { readonly type: 'campus'; readonly campusId: string }
  | { readonly type: 'own' };

/** A role assigned directly in the database: to the account's membership of the institution, at the scope. */
export interface AssignmentInput {
  readonly institution: TestInstitution;
  readonly account: TestAccount;
  readonly roleId: string;
  /** The whole institution when absent. */
  readonly scope?: ScopeInput;
}

/** A new member to sign in at the host of their institution, holding a role with the keys institution-wide. */
export interface MemberInput {
  readonly institution: TestInstitution;
  readonly host: string;
  readonly permissions: readonly PermissionKey[];
}

let roleCount = 0;

/** A role name unique in this test file. */
export function uniqueRoleName(prefix = 'Invented role'): string {
  roleCount += 1;
  return `${prefix} ${String(roleCount)}`;
}

/** Creates a role with its keys, as the app role in the institution's transaction, and returns its id. */
export async function createRole(
  fx: AuthFixture,
  institution: TestInstitution,
  input: RoleInput = {},
): Promise<RoleId> {
  return fx.tenantDb.run(ctxFor(institution), async (trx) => {
    const role = await trx
      .insertInto('platform.role')
      .values({
        institution_id: institution.id,
        name: input.name ?? uniqueRoleName(),
        requires_mfa: input.requiresMfa ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const key of input.permissions ?? []) {
      await trx
        .insertInto('platform.role_permission')
        .values({ institution_id: institution.id, role_id: role.id, permission_key: key })
        .execute();
    }
    return parseRoleId(role.id);
  });
}

/** The id of the account's membership of the institution. Throws when it has none. */
export async function membershipIdOf(
  fx: AuthFixture,
  account: TestAccount,
  institution: TestInstitution,
): Promise<MembershipId> {
  const row = await fx.tenantDb.run(ctxFor(institution), (trx) =>
    trx
      .selectFrom('platform.membership')
      .select('id')
      .where('account_id', '=', account.id)
      .executeTakeFirstOrThrow(),
  );
  return parseMembershipId(row.id);
}

/** Assigns the role, as the app role, and returns the assignment's id. */
export async function assignRole(
  fx: AuthFixture,
  assignment: AssignmentInput,
): Promise<RoleAssignmentId> {
  const { institution, scope = { type: 'institution' } } = assignment;
  const membershipId = await membershipIdOf(fx, assignment.account, institution);
  return fx.tenantDb.run(ctxFor(institution), async (trx) => {
    const row = await trx
      .insertInto('platform.role_assignment')
      .values({
        institution_id: institution.id,
        membership_id: membershipId,
        role_id: assignment.roleId,
        scope_type: scope.type,
        campus_id: scope.type === 'campus' ? scope.campusId : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return parseRoleAssignmentId(row.id);
  });
}

/** A new member of the institution who holds a role with the keys institution-wide. The role requires no MFA. */
export async function memberWith(
  fx: AuthFixture,
  institution: TestInstitution,
  permissions: readonly PermissionKey[],
): Promise<TestAccount> {
  const account = await createMember(fx, [institution]);
  const roleId = await createRole(fx, institution, { permissions });
  await assignRole(fx, { institution, account, roleId });
  return account;
}

/** A signed-in member and the Cookie header of their session. */
export interface SignedInMember {
  readonly account: TestAccount;
  readonly cookie: string;
}

/** A new member holding the keys institution-wide, signed in at the host. */
export async function signedInWith(fx: AuthFixture, member: MemberInput): Promise<SignedInMember> {
  const account = await memberWith(fx, member.institution, member.permissions);
  return { account, cookie: await signIn(fx.api, member.host, account) };
}

/** A permission check's scope of the type, at the id. An institution scope names no id, so the id is not used. */
export function scopeAt(type: ScopeType, id: string): Scope {
  switch (type) {
    case 'institution':
      return { type };
    case 'campus':
      return { type, id: parseCampusId(id) };
    case 'department':
      return { type, id: parseDepartmentId(id) };
    case 'program':
      return { type, id: parseProgramId(id) };
    case 'own':
      return { type, id: parseMembershipId(id) };
    default: {
      const unknown: never = type;
      throw new Error(`Unknown scope type: ${String(unknown)}`);
    }
  }
}

/** The context the account's requests run under at the institution. */
export function memberCtx(account: TestAccount, institution: TestInstitution): RequestContext {
  return { institutionId: institution.id, accountId: account.id, actor: accountActor(account.id) };
}

/** The role routes, sent at one address with one session. */
export interface RoleApi {
  list(): Test;
  create(body: object): Test;
  update(id: string, body: object): Test;
  setPermissions(id: string, body: object): Test;
  archive(id: string): Test;
  assignments(id: string): Test;
  assign(id: string, body: object): Test;
  archiveAssignment(id: string, assignmentId: string): Test;
}

/** The role routes at the host, sent with the Cookie header. */
export function roleApi(api: Api, host: string, cookie: string): RoleApi {
  const at = (test: Test): Test => test.set('Host', host).set('Cookie', cookie);
  const rolePath = (id: string): string => `${ROLES_PATH}/${id}`;
  return {
    list: () => at(api.get(ROLES_PATH)),
    create: (body) => at(api.post(ROLES_PATH)).send(body),
    update: (id, body) => at(api.patch(rolePath(id))).send(body),
    setPermissions: (id, body) => at(api.put(`${rolePath(id)}/permissions`)).send(body),
    archive: (id) => at(api.post(`${rolePath(id)}/archive`)),
    assignments: (id) => at(api.get(`${rolePath(id)}/assignments`)),
    assign: (id, body) => at(api.post(`${rolePath(id)}/assignments`)).send(body),
    archiveAssignment: (id, assignmentId) =>
      at(api.post(`${rolePath(id)}/assignments/${assignmentId}/archive`)),
  };
}

/** The role a response carries. */
export function roleOf(response: { readonly body: unknown }): RoleBody {
  return roleSchema.parse(bodyOf(response));
}

/** The error a response carries. */
export function errorOf(response: { readonly body: unknown }): z.infer<typeof errorSchema> {
  return errorSchema.parse(bodyOf(response));
}

/** The error code a response carries, and the names of the fields it points at, sorted. */
export function errorSummary(response: { readonly body: unknown }): {
  readonly error: string;
  readonly fields: string[];
} {
  const { error, fields } = errorOf(response);
  return { error, fields: Object.keys(fields ?? {}).sort() };
}
