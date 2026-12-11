import type { IncomingMessage } from 'node:http';
import { accountActor, ANONYMOUS_ACTOR, operatorActor } from '../actor';
import type { RequestContext } from '../db/types';
import type { AccountId, SupportGrantId } from '../ids';
import type { Institution } from './institution';

interface ResolvedRequest {
  readonly institution: Institution;
  readonly context: RequestContext;
}

// Keyed by the request object itself, so nothing is added to the request. Entries are set by attachInstitution,
// attachAccount and attachOperator only.
const resolvedRequests = new WeakMap<IncomingMessage, ResolvedRequest>();

function resolved(req: IncomingMessage): ResolvedRequest {
  const entry = resolvedRequests.get(req);
  if (entry === undefined) {
    // Only a route that the tenancy middleware does not cover can get here: a programming error.
    throw new Error('No institution was resolved for this request');
  }
  return entry;
}

/** Records the institution a request is for, with an anonymous context. Called by the tenancy middleware only. */
export function attachInstitution(req: IncomingMessage, institution: Institution): void {
  resolvedRequests.set(req, {
    institution,
    context: { institutionId: institution.id, accountId: null, actor: ANONYMOUS_ACTOR },
  });
}

/**
 * Runs the rest of the request as the signed-in account: its database work is recorded under account:<id>.
 * Called by the sign-in guard only, once it has checked the session. Throws if no institution was resolved.
 */
export function attachAccount(req: IncomingMessage, accountId: AccountId): void {
  const { institution } = resolved(req);
  resolvedRequests.set(req, {
    institution,
    context: { institutionId: institution.id, accountId, actor: accountActor(accountId) },
  });
}

/**
 * Runs the rest of the request as an operator under the support grant: its database work is recorded under
 * operator:<id>, and its permissions come from the grant (Access checks it is still live). Called by the sign-in guard
 * only, once it has checked the session and the grant. Throws if no institution was resolved.
 */
export function attachOperator(
  req: IncomingMessage,
  accountId: AccountId,
  supportGrantId: SupportGrantId,
): void {
  const { institution } = resolved(req);
  resolvedRequests.set(req, {
    institution,
    context: {
      institutionId: institution.id,
      accountId,
      actor: operatorActor(accountId),
      supportGrantId,
    },
  });
}

/** The institution the request is for. Throws if the request never passed the tenancy middleware. */
export function getInstitution(req: IncomingMessage): Institution {
  return resolved(req).institution;
}

/** The context to run the request's database work under. Throws if the request never passed the tenancy middleware. */
export function getContext(req: IncomingMessage): RequestContext {
  return resolved(req).context;
}
