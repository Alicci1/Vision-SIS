import type { Tx } from '../db/types';
import type { InstitutionId } from '../ids';
import { PERMISSIONS, type PermissionKey } from './permissions';

/** A role every school starts with, which it can copy, change or archive like any role of its own. */
interface StarterRole {
  /** School data in English, as the school's own role names are: not a translated interface string. */
  readonly name: string;
  readonly requiresMfa: boolean;
  readonly permissions: readonly PermissionKey[];
}

/** The starter role that holds every key. The operator command assigns it to a new school's first administrator. */
export const INSTITUTION_ADMINISTRATOR = 'Institution administrator';

const STARTER_ROLES: readonly StarterRole[] = [
  { name: INSTITUTION_ADMINISTRATOR, requiresMfa: true, permissions: PERMISSIONS },
  { name: 'Registrar', requiresMfa: true, permissions: [] },
  { name: 'Business office', requiresMfa: true, permissions: [] },
  { name: 'Program director', requiresMfa: true, permissions: [] },
  { name: 'Instructor', requiresMfa: true, permissions: [] },
  { name: 'Student', requiresMfa: false, permissions: [] },
];

/**
 * Creates the starter roles at the institution, inside the caller's transaction, which must be the institution's (its
 * institution and actor set). A starter role whose name the institution already has in any case, live or archived, is
 * left alone, so running the seed again creates nothing and never brings back a role the school archived or changes
 * one it edited.
 */
export async function seedStarterRoles(trx: Tx, institutionId: InstitutionId): Promise<void> {
  // Folded by the database, as the index that keeps live names unique folds them. The starter names are ASCII, so
  // folding them in code gives the same result.
  const existing = await trx
    .selectFrom('platform.role')
    .select((eb) => eb.fn<string>('lower', ['name']).as('folded'))
    .where('institution_id', '=', institutionId)
    .execute();
  const taken = new Set(existing.map((row) => row.folded));
  for (const starter of STARTER_ROLES.filter((role) => !taken.has(role.name.toLowerCase()))) {
    const role = await trx
      .insertInto('platform.role')
      .values({
        institution_id: institutionId,
        name: starter.name,
        requires_mfa: starter.requiresMfa,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (starter.permissions.length > 0) {
      await trx
        .insertInto('platform.role_permission')
        .values(
          starter.permissions.map((key) => ({
            institution_id: institutionId,
            role_id: role.id,
            permission_key: key,
          })),
        )
        .execute();
    }
  }
}
