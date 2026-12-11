// Single sign-on through each school's own OpenID Connect provider. The provider here is a local mock written from the
// OpenID Connect specifications: the connector is not verified against the live vendors (Microsoft Entra ID, Google).
// The account is matched by the provider's verified email; a provider-authenticated session counts as MFA-verified.
// Refusals are in auth-oidc-refusals.int.spec.ts and auth-oidc-tokens.int.spec.ts, the session in
// auth-oidc-session.int.spec.ts, the table in auth-oidc-db.int.spec.ts.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bodyOf } from './helpers/app';
import {
  addMembership,
  CCI_HOST,
  cookieHeaderOf,
  createAccount,
  createMember,
  getMe,
  OAK_HOST,
  sessionCookieOf,
  setCookiesOf,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { MockOidcProvider, type MockLogin } from './helpers/mock-oidc-provider';
import {
  addProvider,
  authorizationUrlOf,
  authorize,
  CCI_CLIENT,
  expectLoginStateCleared,
  getCallback,
  getStart,
  INSECURE_ISSUER_ENV,
  LOGIN_STATE_COOKIE,
  LOGIN_STATE_LIFETIME_MS,
  loginStateCookieOf,
  loginStateHeaderOf,
  locationOf,
  OAK_CLIENT,
  OIDC_EMAIL_UNVERIFIED,
  OIDC_NO_ACCESS,
  OIDC_NOT_CONFIGURED,
  OIDC_STATE_INVALID,
  openLoginState,
  rowCounts,
  signInThroughProvider,
} from './helpers/oidc';
import { ctxFor, seedInstitution } from './helpers/tenancy';

const MS_PER_SECOND = 1000;
const loginStateSchema = z.strictObject({
  institutionId: z.string(),
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  expiresAt: z.string(),
});

describe('single sign-on', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: INSECURE_ISSUER_ENV });
    idp = await MockOidcProvider.start([CCI_CLIENT, OAK_CLIENT], fx.clock);
    // CCI uses single sign-on; Oak has no provider.
    await addProvider(fx, fx.cci, { issuer: idp.issuer, client: CCI_CLIENT });
  });

  afterAll(async () => {
    try {
      await fx.close();
    } finally {
      await idp.close();
    }
  });

  /** The provider's next sign-ins are the account, with its email verified, unless overridden. */
  function loginAs(account: TestAccount, login: Partial<MockLogin> = {}): void {
    idp.setLogin({
      subject: `subject-${account.id}`,
      email: account.email,
      emailVerified: true,
      ...login,
    });
  }

  it('signs a member in and redirects to /', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada);
    const callback = await signInThroughProvider(fx.api, CCI_HOST);
    expect(callback.status).toBe(302);
    expect(locationOf(callback)).toBe('/');
    expect(callback.headers['cache-control']).toBe('no-store');
    expectLoginStateCleared(callback);
    const me = await getMe(fx.api, CCI_HOST, cookieHeaderOf(callback)).expect(200);
    expect(bodyOf(me)).toMatchObject({
      account: { id: ada.id, email: ada.email },
      institution: { id: fx.cci.id, slug: 'cci' },
    });
  });

  it('returns 400 when the state does not match', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada);
    const before = await rowCounts(fx);
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    const back = await authorize(authorizationUrlOf(start));
    back.searchParams.set('state', 'not-the-state-that-was-sent');
    const tokenRequests = idp.count('/token');
    const callback = await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start)).expect(
      400,
    );
    expect(bodyOf(callback)).toEqual(OIDC_STATE_INVALID);
    expectLoginStateCleared(callback);
    // No code was exchanged and no session started.
    expect(idp.count('/token')).toBe(tokenRequests);
    expect(await rowCounts(fx)).toEqual(before);
  });

  it.each<[string, Partial<MockLogin>]>([
    ['email_verified is false', { emailVerified: false }],
    ['email_verified is missing', { emailVerified: undefined }],
    ['email_verified is the text "true"', { emailVerified: 'true' }],
    ['the email is missing', { email: undefined }],
  ])('returns 403 when the provider does not confirm the email: %s', async (_case, login) => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada, login);
    const before = await rowCounts(fx);
    const callback = await signInThroughProvider(fx.api, CCI_HOST);
    expect(callback.status).toBe(403);
    expect(bodyOf(callback)).toEqual(OIDC_EMAIL_UNVERIFIED);
    expectLoginStateCleared(callback);
    expect(await rowCounts(fx)).toEqual(before);
  });

  it('returns 403 and creates nothing for a valid identity with no membership here', async () => {
    const oakOnly = await createMember(fx, [fx.oak]);
    loginAs(oakOnly);
    const before = await rowCounts(fx);
    const callback = await signInThroughProvider(fx.api, CCI_HOST);
    expect(callback.status).toBe(403);
    expect(bodyOf(callback)).toEqual(OIDC_NO_ACCESS);
    // The one cookie set is the cleared login state: no session cookie.
    expect(setCookiesOf(callback)).toHaveLength(1);
    expectLoginStateCleared(callback);
    // An identity no account has: no account is made for it either.
    idp.setLogin({ subject: 'stranger', email: 'stranger@example.test', emailVerified: true });
    const stranger = await signInThroughProvider(fx.api, CCI_HOST);
    expect(stranger.status).toBe(403);
    expect(bodyOf(stranger)).toEqual(OIDC_NO_ACCESS);
    expect(await rowCounts(fx)).toEqual(before);
  });

  it("never uses one institution's provider on another institution's address", async () => {
    const ada = await createMember(fx, [fx.cci, fx.oak]);
    loginAs(ada);
    // Oak has no provider, so CCI's is not used there, and the provider is never contacted.
    const requests = idp.requests.length;
    const oakStart = await getStart(fx.api, OAK_HOST).expect(404);
    expect(bodyOf(oakStart)).toEqual(OIDC_NOT_CONFIGURED);
    expect(idp.requests).toHaveLength(requests);
    // A CCI sign-in brought back to Oak's address is refused before any code is exchanged.
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    const back = await authorize(authorizationUrlOf(start));
    const tokenRequests = idp.count('/token');
    const atOak = await getCallback(fx.api, OAK_HOST, back, loginStateHeaderOf(start)).expect(400);
    expect(bodyOf(atOak)).toEqual(OIDC_STATE_INVALID);
    expect(idp.count('/token')).toBe(tokenRequests);
    // Inside Oak's transaction, CCI's provider row does not exist.
    const seen = await fx.tenantDb.run(ctxFor(fx.oak), (trx) =>
      trx.selectFrom('platform.oidc_provider').select('id').execute(),
    );
    expect(seen).toEqual([]);
  });

  it('uses each school its own provider client and callback address', async () => {
    const elm = await seedInstitution(fx.systemDb, { slug: 'elm', name: 'Elm School' });
    const elmHost = 'elm.test.local';
    await addProvider(fx, elm, {
      issuer: idp.issuer,
      client: { clientId: 'elm-client', clientSecret: 'x' },
    });
    const atElm = authorizationUrlOf(await getStart(fx.api, elmHost).expect(302));
    const atCci = authorizationUrlOf(await getStart(fx.api, CCI_HOST).expect(302));
    expect(atElm.searchParams.get('client_id')).toBe('elm-client');
    expect(atElm.searchParams.get('redirect_uri')).toBe(
      `https://${elmHost}/api/v1/auth/oidc/callback`,
    );
    expect(atCci.searchParams.get('client_id')).toBe(CCI_CLIENT.clientId);
    expect(atCci.searchParams.get('redirect_uri')).toBe(CCI_CLIENT.redirectUri);
  });

  it('starts with PKCE S256, a state and a nonce, sealed in a ten-minute cookie', async () => {
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    expect(start.headers['cache-control']).toBe('no-store');
    const url = authorizationUrlOf(start);
    expect(`${url.origin}${url.pathname}`).toBe(`${idp.issuer}/authorize`);
    const params = Object.fromEntries(url.searchParams);
    const { state, nonce, code_challenge: codeChallenge, ...fixed } = params;
    expect(fixed).toEqual({
      response_type: 'code',
      client_id: CCI_CLIENT.clientId,
      redirect_uri: CCI_CLIENT.redirectUri,
      scope: 'openid email',
      code_challenge_method: 'S256',
    });
    const cookie = loginStateCookieOf(start);
    expect(cookie).toEqual({
      name: LOGIN_STATE_COOKIE,
      value: cookie.value,
      maxAge: LOGIN_STATE_LIFETIME_MS / MS_PER_SECOND,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    // The cookie is sealed: none of what it holds can be read from it.
    const sealed = loginStateSchema.parse(openLoginState(fx, start));
    for (const secret of [sealed.state, sealed.nonce, sealed.codeVerifier]) {
      expect(cookie.value).not.toContain(secret);
    }
    expect(sealed).toEqual({
      institutionId: fx.cci.id,
      state,
      nonce,
      codeVerifier: sealed.codeVerifier,
      expiresAt: new Date(fx.clock.now().getTime() + LOGIN_STATE_LIFETIME_MS).toISOString(),
    });
    // RFC 7636: a verifier of 43 to 128 unreserved characters, and the challenge its SHA-256 in base64url.
    expect(sealed.codeVerifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(codeChallenge).toBe(
      createHash('sha256').update(sealed.codeVerifier).digest('base64url'),
    );
    // Every start makes new values.
    const again = loginStateSchema.parse(openLoginState(fx, await getStart(fx.api, CCI_HOST)));
    expect(again.state).not.toBe(sealed.state);
    expect(again.nonce).not.toBe(sealed.nonce);
    expect(again.codeVerifier).not.toBe(sealed.codeVerifier);
  });

  it('builds the callback address from the resolved host alone', async () => {
    const start = await getStart(fx.api, 'CCI.Test.Local:8443')
      .set('X-Forwarded-Host', 'attacker.example')
      .set('X-Forwarded-Proto', 'http')
      .set('Forwarded', 'host=attacker.example;proto=http')
      .expect(302);
    expect(authorizationUrlOf(start).searchParams.get('redirect_uri')).toBe(CCI_CLIENT.redirectUri);
  });

  it('sends the token request the redirect URI of the resolved host, whatever the forwarded headers say', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada);
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    const back = await authorize(authorizationUrlOf(start));
    const callback = await getCallback(
      fx.api,
      'CCI.Test.Local:8443',
      back,
      loginStateHeaderOf(start),
    )
      .set('X-Forwarded-Host', 'attacker.example')
      .set('X-Forwarded-Proto', 'http')
      .set('Forwarded', 'host=attacker.example;proto=http')
      .expect(302);
    expect(locationOf(callback)).toBe('/');
    expect(idp.tokenRedirectUris.at(-1)).toBe(CCI_CLIENT.redirectUri);
  });

  it("signs in when the answer carries Google's extra parameters, and still lands on /", async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada);
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    const back = await authorize(authorizationUrlOf(start));
    back.searchParams.set('scope', 'email openid https://www.googleapis.com/auth/userinfo.email');
    back.searchParams.set('authuser', '0');
    back.searchParams.set('hd', 'example.test');
    back.searchParams.set('prompt', 'none');
    const callback = await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start)).expect(
      302,
    );
    expect(locationOf(callback)).toBe('/');
    await getMe(fx.api, CCI_HOST, cookieHeaderOf(callback)).expect(200);
  });

  it('matches the email as password sign-in does, also for an account without a password', async () => {
    const ada = await createAccount(fx, { email: 'ada.sso@example.test', password: null });
    await addMembership(fx, ada, fx.cci);
    idp.setLogin({ subject: 'ada', email: '  Ada.SSO@Example.TEST ', emailVerified: true });
    const callback = await signInThroughProvider(fx.api, CCI_HOST);
    expect(callback.status).toBe(302);
    const me = await getMe(fx.api, CCI_HOST, cookieHeaderOf(callback)).expect(200);
    expect(bodyOf(me)).toMatchObject({ account: { id: ada.id } });
    expect(sessionCookieOf(callback).value).not.toBe('');
  });
});
