import type { IncomingMessage } from 'node:http';
import type { SessionId } from '../ids';
import type { AccountSummary } from './account.service';

/** Who a request is signed in as, and through which session. */
export interface SignedIn {
  readonly sessionId: SessionId;
  readonly account: AccountSummary;
}

// Keyed by the request object itself, so nothing is added to the request. Entries are set by the AuthGuard only.
const signedInRequests = new WeakMap<IncomingMessage, SignedIn>();

/** Records the checked session of a request. Called by the AuthGuard only. */
export function attachSignedIn(req: IncomingMessage, signedIn: SignedIn): void {
  signedInRequests.set(req, signedIn);
}

/** Who the request is signed in as. Throws for a request the AuthGuard did not let through. */
export function getSignedIn(req: IncomingMessage): SignedIn {
  const signedIn = signedInRequests.get(req);
  if (signedIn === undefined) {
    // Only a route without the AuthGuard can get here: a programming error.
    throw new Error('The request is not signed in');
  }
  return signedIn;
}
