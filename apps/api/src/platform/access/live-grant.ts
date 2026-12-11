import type { Tx } from '../db/types';
import {
  parseSupportGrantId,
  type AccountId,
  type InstitutionId,
  type SupportGrantId,
} from '../ids';

/**
 * A support grant that is live: given to an operator account, started (created_at <= now), not revoked, and not yet at
 * its end (now < expires_at), by the app's clock. A grant dated in the future is not live yet, so the 72-hour cap the
 * database keeps on created_at to expires_at bounds real time too.
 */
export interface LiveGrant {
  readonly id: SupportGrantId;
  readonly expiresAt: Date;
}

/** Which grant to look for: one institution's, given to one account. */
export interface GrantHolder {
  readonly institutionId: InstitutionId;
  readonly accountId: AccountId;
}

/**
 * The live grant the institution gave the account, if the account is still an operator: started, not revoked, and not
 * at its end by now. The one that lasts longest when there are several. Null otherwise. Runs in the caller's
 * transaction, which must be the institution's.
 */
export async function liveGrantOf(
  trx: Tx,
  holder: GrantHolder,
  now: Date,
): Promise<LiveGrant | null> {
  const row = await trx
    .selectFrom('platform.support_grant as g')
    .innerJoin('platform.account as a', 'a.id', 'g.operator_account_id')
    .select(['g.id', 'g.expires_at'])
    .where('g.institution_id', '=', holder.institutionId)
    .where('g.operator_account_id', '=', holder.accountId)
    .where('g.created_at', '<=', now)
    .where('g.revoked_at', 'is', null)
    .where('g.expires_at', '>', now)
    .where('a.is_operator', '=', true)
    .orderBy('g.expires_at', 'desc')
    .orderBy('g.id')
    .executeTakeFirst();
  return row === undefined ? null : { id: parseSupportGrantId(row.id), expiresAt: row.expires_at };
}

/**
 * True when the grant is the institution's, was given to the account, the account is still an operator, and the grant
 * has started and is neither revoked nor at its end by now. Runs in the caller's transaction, which must be the
 * institution's.
 */
export async function isGrantLive(
  trx: Tx,
  holder: GrantHolder,
  grantId: SupportGrantId,
  now: Date,
): Promise<boolean> {
  const row = await trx
    .selectFrom('platform.support_grant as g')
    .innerJoin('platform.account as a', 'a.id', 'g.operator_account_id')
    .select('g.id')
    .where('g.id', '=', grantId)
    .where('g.institution_id', '=', holder.institutionId)
    .where('g.operator_account_id', '=', holder.accountId)
    .where('g.created_at', '<=', now)
    .where('g.revoked_at', 'is', null)
    .where('g.expires_at', '>', now)
    .where('a.is_operator', '=', true)
    .executeTakeFirst();
  return row !== undefined;
}
