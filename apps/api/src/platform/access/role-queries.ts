import type { Tx } from '../db/types';
import { parseRoleId, type InstitutionId, type RoleId } from '../ids';
import { isPermissionKey, sortedKeys, type PermissionKey } from './permissions';

/** The name of the index that keeps live role names unique within an institution, ignoring case (0012). */
export const ROLE_NAME_UNIQUE = 'role_name_unique';

/** A role as the API shows it: live, with its live keys. */
export interface RoleView {
  readonly id: RoleId;
  readonly name: string;
  readonly requiresMfa: boolean;
  readonly permissions: readonly PermissionKey[];
}

/** The columns of a role the API shows. */
export interface RoleRow {
  readonly id: string;
  readonly name: string;
  readonly requires_mfa: boolean;
}

/** A live key of a role. */
export interface KeyRow {
  readonly id: string;
  readonly role_id: string;
  readonly permission_key: string;
}

/** Keys to add to a role of an institution. */
export interface NewKeys {
  readonly institutionId: InstitutionId;
  readonly roleId: RoleId;
  readonly keys: readonly PermissionKey[];
}

/**
 * The live role with the id at the institution, or undefined: archived, another school's (which row security hides as
 * well) or unknown.
 */
export async function findLiveRole(
  trx: Tx,
  institutionId: InstitutionId,
  roleId: RoleId,
): Promise<RoleRow | undefined> {
  return trx
    .selectFrom('platform.role')
    .select(['id', 'name', 'requires_mfa'])
    .where('id', '=', roleId)
    .where('institution_id', '=', institutionId)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
}

/** As findLiveRole, and the row stays locked until the transaction ends, so changes to one role run one at a time. */
export async function lockLiveRole(
  trx: Tx,
  institutionId: InstitutionId,
  roleId: RoleId,
): Promise<RoleRow | undefined> {
  return trx
    .selectFrom('platform.role')
    .select(['id', 'name', 'requires_mfa'])
    .where('id', '=', roleId)
    .where('institution_id', '=', institutionId)
    .where('archived_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** The live keys of the roles. */
export async function liveKeyRows(
  trx: Tx,
  institutionId: InstitutionId,
  roleIds: readonly RoleId[],
): Promise<KeyRow[]> {
  if (roleIds.length === 0) {
    return [];
  }
  return trx
    .selectFrom('platform.role_permission')
    .select(['id', 'role_id', 'permission_key'])
    .where('institution_id', '=', institutionId)
    .where('role_id', 'in', roleIds)
    .where('archived_at', 'is', null)
    .execute();
}

/** Adds the keys to the role. */
export async function insertKeys(trx: Tx, added: NewKeys): Promise<void> {
  if (added.keys.length === 0) {
    return;
  }
  await trx
    .insertInto('platform.role_permission')
    .values(
      added.keys.map((key) => ({
        institution_id: added.institutionId,
        role_id: added.roleId,
        permission_key: key,
      })),
    )
    .execute();
}

/** The role as the API shows it. A stored key the API no longer defines grants nothing, so it is not shown. */
export function roleView(row: RoleRow, keys: readonly string[]): RoleView {
  return {
    id: parseRoleId(row.id),
    name: row.name,
    requiresMfa: row.requires_mfa,
    permissions: sortedKeys(keys.filter(isPermissionKey)),
  };
}
