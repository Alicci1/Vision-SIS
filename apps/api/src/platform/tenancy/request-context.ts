import type { IncomingMessage } from 'node:http';
import type { RequestContext } from '../db/types';
import type { Institution } from './institution';

/** The actor recorded for work done on a request before anyone has signed in. */
export const ANONYMOUS_ACTOR = 'anonymous';

interface ResolvedRequest {
  readonly institution: Institution;
  readonly context: RequestContext;
}

// Keyed by the request object itself, so nothing is added to the request. Entries are set by attachInstitution only.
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

/** The institution the request is for. Throws if the request never passed the tenancy middleware. */
export function getInstitution(req: IncomingMessage): Institution {
  return resolved(req).institution;
}

/** The context to run the request's database work under. Throws if the request never passed the tenancy middleware. */
export function getContext(req: IncomingMessage): RequestContext {
  return resolved(req).context;
}
