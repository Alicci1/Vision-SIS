/** The single sign-on controller's route, under the API's prefix. */
export const OIDC_ROUTE = 'auth/oidc';
/** The route the provider sends the browser back to. */
export const OIDC_CALLBACK_ROUTE = 'callback';
// The API's global prefix (app.module.ts) and the routes above: the path the callback is served at.
const CALLBACK_PATH = `/api/v1/${OIDC_ROUTE}/${OIDC_CALLBACK_ROUTE}`;

/**
 * Where the provider sends the browser back to: the callback at the school's own address, over HTTPS. The start and
 * the callback both build it here, from the hostname the tenancy layer resolved and checked (getRequestHost), never
 * from forwarded headers or any other request input, so the two always agree and name only a real school address.
 */
export function oidcRedirectUri(hostname: string): string {
  return `https://${hostname}${CALLBACK_PATH}`;
}
