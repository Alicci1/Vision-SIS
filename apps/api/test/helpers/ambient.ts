import { sql } from 'kysely';
import type { TenantDb } from '../../src/platform/db/tenant-db';
import type { RequestContext, Tx } from '../../src/platform/db/types';
import { ctxFor, type TestInstitution } from './tenancy';

/** The value of a setting in the transaction trx runs in. */
export async function settingIn(trx: Tx, name: string): Promise<string> {
  const { rows } = await sql<{ value: string }>`select current_setting(${name}) as value`.execute(
    trx,
  );
  return rows[0]?.value ?? '';
}

/** Inserts a role of the context's institution, in trx. */
export async function insertRole(trx: Tx, ctx: RequestContext, name: string): Promise<void> {
  await trx
    .insertInto('platform.role')
    .values({ institution_id: ctx.institutionId, name })
    .execute();
}

/** Role names not used before in one test file, each starting with the prefix. */
export class RoleNames {
  #count = 0;

  constructor(private readonly prefix: string) {}

  next(): string {
    this.#count += 1;
    return `${this.prefix} ${String(this.#count)}`;
  }
}

/** The names of the roles, among those given, that are stored for the institution, read in a fresh transaction. */
export async function storedRoles(
  tenantDb: TenantDb,
  institution: TestInstitution,
  names: readonly string[],
): Promise<string[]> {
  const rows = await tenantDb.run(ctxFor(institution), (trx) =>
    trx.selectFrom('platform.role').select('name').where('name', 'in', names).execute(),
  );
  return rows.map((row) => row.name).sort();
}
