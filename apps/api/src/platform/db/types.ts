import type { Kysely, Transaction } from 'kysely';
import type { AccountId, InstitutionId, SupportGrantId } from '../ids';
import type { DB } from './generated/db';

/** The typed query builder over the connection pool. Only TenantDb and SystemDb use it directly. */
export type Database = Kysely<DB>;

/** A transaction opened by TenantDb.run or SystemDb.run. */
export type Tx = Transaction<DB>;

/** Who is acting, and for which institution. Every tenant query runs under one. */
export interface RequestContext {
  readonly institutionId: InstitutionId;
  readonly accountId: AccountId | null;
  /** Recorded by the audit trail, for example `account:<id>`, `operator:<id>`, `anonymous` or `system:<job>`. */
  readonly actor: string;
  /**
   * Set only for an operator's session: the support grant it was signed in under. Access checks that the grant is still
   * live, for this account, on every check.
   */
  readonly supportGrantId?: SupportGrantId;
}
