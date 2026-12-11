import type { IncomingMessage } from 'node:http';

// Keyed by the request object itself, so nothing is added to the request. Entries are set by the tenancy middleware
// only, once the host has resolved to an active institution.
const requestHosts = new WeakMap<IncomingMessage, string>();

/**
 * Records the hostname the request's institution was resolved from: the Host header, checked and lowercased, with no
 * port. Called by the tenancy middleware only.
 */
export function attachRequestHost(req: IncomingMessage, hostname: string): void {
  requestHosts.set(req, hostname);
}

/**
 * The hostname the request's institution was resolved from. The one source for building an address of this school
 * from a request, such as a single sign-on callback: never a forwarded header or other request input. Throws if the
 * request never passed the tenancy middleware.
 */
export function getRequestHost(req: IncomingMessage): string {
  const hostname = requestHosts.get(req);
  if (hostname === undefined) {
    // Only a route that the tenancy middleware does not cover can get here: a programming error.
    throw new Error('No institution was resolved for this request');
  }
  return hostname;
}
