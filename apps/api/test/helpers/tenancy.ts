import type { Insertable } from 'kysely';
import { systemActor } from '../../src/platform/actor';
import type { PlatformCampus, PlatformInstitution } from '../../src/platform/db/generated/db';
import type { SystemDb } from '../../src/platform/db/system-db';
import type { TenantDb } from '../../src/platform/db/tenant-db';
import type { RequestContext, Tx } from '../../src/platform/db/types';
import { parseInstitutionId, type InstitutionId } from '../../src/platform/ids';
import type { InstitutionStatus } from '../../src/platform/tenancy/institution';

/** The actor the test helpers record their changes under: system:test. */
export const TEST_ACTOR = systemActor('test');
const TEST_TIME_ZONE = 'America/Los_Angeles';
const TEST_LOCALE = 'en-US';
const TEST_CURRENCY = 'USD';

export type InstitutionInput = Partial<Insertable<PlatformInstitution>>;
export type CampusInput = Pick<Insertable<PlatformCampus>, 'institution_id'> &
  Partial<Insertable<PlatformCampus>>;

export interface TestInstitution {
  readonly id: InstitutionId;
  readonly slug: string;
}

let institutionCount = 0;

/** A valid new institution with an invented name and a slug unique in this test file. */
export function buildInstitution(input: InstitutionInput = {}): Insertable<PlatformInstitution> {
  institutionCount += 1;
  const n = String(institutionCount);
  return {
    slug: `school-${n}`,
    name: `Invented School ${n}`,
    time_zone: TEST_TIME_ZONE,
    locale: TEST_LOCALE,
    currency: TEST_CURRENCY,
    ...input,
  };
}

/** A valid new campus for the given institution. */
export function buildCampus(input: CampusInput): Insertable<PlatformCampus> {
  return { name: 'Main Campus', time_zone: TEST_TIME_ZONE, ...input };
}

/** A request context for one institution, with no signed-in account. */
export function ctxFor(
  institution: Pick<TestInstitution, 'id'>,
  actor: string = TEST_ACTOR,
): RequestContext {
  return { institutionId: institution.id, accountId: null, actor };
}

/** Inserts a campus inside a tenant transaction. */
export async function insertCampus(trx: Tx, input: CampusInput): Promise<void> {
  await trx.insertInto('platform.campus').values(buildCampus(input)).execute();
}

/** Creates a campus with the given name in its own tenant transaction and returns its id. */
export async function createCampus(
  tenantDb: TenantDb,
  ctx: RequestContext,
  name: string,
): Promise<string> {
  return tenantDb.run(ctx, async (trx) => {
    const row = await trx
      .insertInto('platform.campus')
      .values(buildCampus({ institution_id: ctx.institutionId, name }))
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  });
}

/** Renames one campus in its own tenant transaction. Throws when the campus is not visible. */
export async function renameCampus(
  tenantDb: TenantDb,
  ctx: RequestContext,
  id: string,
  name: string,
): Promise<void> {
  await tenantDb.run(ctx, async (trx) => {
    const result = await trx
      .updateTable('platform.campus')
      .set({ name })
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    if (result.numUpdatedRows !== 1n) {
      throw new Error('Campus not found');
    }
  });
}

/** Creates an institution through SystemDb, as the app role, recorded as system:test. */
export async function seedInstitution(
  systemDb: SystemDb,
  input: InstitutionInput = {},
): Promise<TestInstitution> {
  const row = await systemDb.run(
    (trx) =>
      trx
        .insertInto('platform.institution')
        .values(buildInstitution(input))
        .returning(['id', 'slug'])
        .executeTakeFirstOrThrow(),
    { actor: TEST_ACTOR },
  );
  return { id: parseInstitutionId(row.id), slug: row.slug };
}

/**
 * Changes an institution's status through SystemDb, as the app role, recorded as system:test. Throws when no
 * institution has the slug.
 */
export async function setInstitutionStatus(
  systemDb: SystemDb,
  slug: string,
  status: InstitutionStatus,
): Promise<void> {
  await systemDb.run(
    async (trx) => {
      const result = await trx
        .updateTable('platform.institution')
        .set({ status })
        .where('slug', '=', slug)
        .executeTakeFirstOrThrow();
      if (result.numUpdatedRows !== 1n) {
        throw new Error(`No institution with slug ${slug}`);
      }
    },
    { actor: TEST_ACTOR },
  );
}

/** Two institutions with one campus each, every row written as the app role. */
export async function seedTwoInstitutionsWithCampus(dbs: {
  readonly systemDb: SystemDb;
  readonly tenantDb: TenantDb;
}): Promise<[TestInstitution, TestInstitution]> {
  const a = await seedInstitution(dbs.systemDb);
  const b = await seedInstitution(dbs.systemDb);
  for (const institution of [a, b]) {
    await dbs.tenantDb.run(ctxFor(institution), (trx) =>
      insertCampus(trx, { institution_id: institution.id }),
    );
  }
  return [a, b];
}
