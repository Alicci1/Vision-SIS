import type { LiveGrant } from '../access/live-grant';
import type { MembershipId } from '../ids';

/**
 * What a session signs its account in as at its institution: a member, through the membership, or an operator, under a
 * support grant the institution gave. Never both: the database holds exactly one of the two links.
 */
export type SessionStanding =
  | { readonly kind: 'member'; readonly membershipId: MembershipId }
  | { readonly kind: 'operator'; readonly grant: LiveGrant };
