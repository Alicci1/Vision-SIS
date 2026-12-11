import * as client from 'openid-client';
import { idTokenProblem, OidcCheckFailed } from './oidc-claims';

// Seconds the provider has to answer each request: discovery, keys and the token exchange.
const PROVIDER_TIMEOUT_SECONDS = 10;
const MS_PER_SECOND = 1000;
// Sign-in needs the person's identity and email, nothing more.
const SCOPE = 'openid email';
const PKCE_METHOD = 'S256';
const HTTPS = 'https:';
const HTTP = 'http:';
// An issuer that is the discovery document's own address makes openid-client skip its issuer check.
const WELL_KNOWN_PATH = '/.well-known/';

/** A school's provider client, as the start of a sign-in uses it. */
export interface ProviderClient {
  /** The issuer exactly as stored: the discovery document and every ID token must name this text. */
  readonly issuer: string;
  /** The same issuer, checked by usableIssuer. */
  readonly issuerUrl: URL;
  readonly clientId: string;
}

/** A school's provider client with its secret, as the token exchange uses it. */
export interface ConfidentialProviderClient extends ProviderClient {
  readonly clientSecret: string;
}

/** A new authorization request: the URL to send the browser to, and what the callback must find again. */
export interface AuthorizationRequest {
  readonly url: URL;
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

/** What the callback checks the provider's answer against: the values its start sent. */
export interface ExpectedAnswer {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
}

/**
 * The issuer as a URL when sign-in may use it: https, or plain http only when allowed (tests, with the local mock
 * provider). Never one with credentials, a query or a fragment (even an empty one), or the address of a discovery
 * document. Null otherwise, so it is refused before any request is made.
 */
export function usableIssuer(issuer: string, allowInsecure: boolean): URL | null {
  if (!URL.canParse(issuer)) {
    return null;
  }
  const url = new URL(issuer);
  const secure = url.protocol === HTTPS || (allowInsecure && url.protocol === HTTP);
  const plain =
    url.username === '' &&
    url.password === '' &&
    !url.href.includes('?') &&
    !url.href.includes('#') &&
    !url.pathname.includes(WELL_KNOWN_PATH);
  return secure && plain ? url : null;
}

/**
 * The provider's configuration from its discovery document. The document must name the stored issuer exactly:
 * openid-client tolerates another issuer for Microsoft's multi-tenant addresses (login.microsoftonline.com with
 * common, organizations or consumers, and *.b2clogin.com) and then takes the expected issuer from each token's own tid
 * claim, which would accept a token from any tenant. ID token signatures are checked against the published keys
 * (openid-client does not check them by default in the code flow, where TLS to the token endpoint stands in for the
 * signature: OpenID Connect Core 1.0, section 3.1.3.7). Token times are checked by the app's clock.
 */
async function discover(
  provider: ProviderClient,
  authentication: client.ClientAuth,
  now: Date,
): Promise<client.Configuration> {
  const execute = [client.enableNonRepudiationChecks];
  if (provider.issuerUrl.protocol === HTTP) {
    // usableIssuer lets a plain-http issuer through only when OIDC_ALLOW_INSECURE_ISSUER is on.
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- openid-client marks it deprecated only to make it stand out; it is reached only with the test-only setting
    execute.push(client.allowInsecureRequests);
  }
  // The seconds between the app's clock and the machine's: none in production, where the app's clock is the machine's.
  const metadata = {
    [client.clockSkew]: Math.round((now.getTime() - Date.now()) / MS_PER_SECOND),
  };
  const config = await client.discovery(
    provider.issuerUrl,
    provider.clientId,
    metadata,
    authentication,
    { execute, timeout: PROVIDER_TIMEOUT_SECONDS },
  );
  if (config.serverMetadata().issuer !== provider.issuer) {
    throw new OidcCheckFailed('OIDC_ISSUER_MISMATCH');
  }
  return config;
}

/**
 * Builds a new authorization request for the code flow, with a new state, nonce and PKCE (S256) verifier. Reads the
 * provider's discovery document; the client secret is not needed for this. Throws what openid-client throws when the
 * provider cannot be reached or used, and OidcCheckFailed when its document names another issuer.
 */
export async function authorizationRequest(
  provider: ProviderClient,
  redirectUri: string,
  now: Date,
): Promise<AuthorizationRequest> {
  const config = await discover(provider, client.None(), now);
  const state = client.randomState();
  const nonce = client.randomNonce();
  const codeVerifier = client.randomPKCECodeVerifier();
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    nonce,
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: PKCE_METHOD,
  });
  return { url, state, nonce, codeVerifier };
}

/**
 * Exchanges the code in the provider's answer (callbackUrl: the redirect URI with the answer's parameters) for an ID
 * token, authenticating with client_secret_post, and checks it: state, PKCE verifier, nonce, issuer, audience, times
 * and signature in openid-client, then the connector's own checks (idTokenProblem). Returns the ID token's claims,
 * unknown until a schema reads them (verifiedEmail). Throws what openid-client throws for any failed check, error
 * answer or unreachable provider, and OidcCheckFailed for a failed check of the connector's own.
 */
export async function exchangeCode(
  provider: ConfidentialProviderClient,
  callbackUrl: URL,
  expected: ExpectedAnswer,
  now: Date,
): Promise<unknown> {
  const config = await discover(provider, client.ClientSecretPost(provider.clientSecret), now);
  const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
    expectedState: expected.state,
    expectedNonce: expected.nonce,
    pkceCodeVerifier: expected.codeVerifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  const problem = idTokenProblem(claims, {
    issuer: provider.issuer,
    clientId: provider.clientId,
    now,
  });
  if (problem !== null) {
    throw new OidcCheckFailed(problem);
  }
  return claims;
}
