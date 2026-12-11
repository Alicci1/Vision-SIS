// ID tokens a provider makes wrongly, and discovery documents that name another issuer than the one stored: each is
// refused with 401 oidc_failed, starts no session and creates nothing. A failure is logged by its class, its code and
// the school, never with its message or cause. The provider is the local mock (not verified against the live vendors).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  setCookiesOf,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { MockOidcProvider, type MockLogin } from './helpers/mock-oidc-provider';
import {
  addProvider,
  authorizationUrlOf,
  authorize,
  CCI_CLIENT,
  expectRefused,
  getCallback,
  getStart,
  INSECURE_ISSUER_ENV,
  loginAs,
  loginStateCookieOf,
  loginStateHeaderOf,
  loginStateSecretsOf,
  locationOf,
  OIDC_FAILED,
  rowCounts,
  signInThroughProvider,
} from './helpers/oidc';
import { seedInstitution } from './helpers/tenancy';

const FAILURE_LOG = 'Single sign-on failed';

describe('single sign-on with a wrongly made ID token or discovery document', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;
  let schoolCount = 0;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: INSECURE_ISSUER_ENV });
    idp = await MockOidcProvider.start([CCI_CLIENT], fx.clock);
    await addProvider(fx, fx.cci, { issuer: idp.issuer, client: CCI_CLIENT });
  });

  afterAll(async () => {
    try {
      await fx.close();
    } finally {
      await idp.close();
    }
  });

  /** The API's failure log lines from the given entry on. */
  function failuresLoggedSince(entry: number): string[] {
    return fx.app.logger.entries
      .slice(entry)
      .map(({ text }) => text)
      .filter((text) => text.startsWith(FAILURE_LOG));
  }

  it.each<[string, Partial<MockLogin>]>([
    ['carries another nonce', { nonce: 'wrong' }],
    ['carries no nonce', { nonce: 'absent' }],
    ['is for another audience', { audience: 'other' }],
    [
      'names another authorized party, with this client as its one audience',
      { authorizedParty: 'other' },
    ],
    ['names another issuer', { issuer: 'other' }],
    ['has expired', { issuedAt: -420, expiresAt: -120 }],
    ['was issued more than five minutes ahead of the clock', { issuedAt: 301, expiresAt: 900 }],
    ['was issued more than ten minutes ago', { issuedAt: -601 }],
    ['is signed with a key the provider does not publish', { signingKey: 'unpublished' }],
    ["is signed by another key under the provider's key id", { signingKey: 'impostor' }],
    ['is not signed (alg none)', { signingKey: 'none' }],
    ['is signed with HS256, keyed with the client secret', { signingKey: 'client-secret' }],
  ])('answers 401 when the ID token %s', async (_case, login) => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(idp, ada, login);
    const before = await rowCounts(fx);
    const response = await signInThroughProvider(fx.api, CCI_HOST);
    await expectRefused(fx, response, { status: 401, body: OIDC_FAILED, before });
  });

  it('answers 401 when the provider answers with an error', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(idp, ada, { error: 'access_denied' });
    const before = await rowCounts(fx);
    const response = await signInThroughProvider(fx.api, CCI_HOST);
    await expectRefused(fx, response, { status: 401, body: OIDC_FAILED, before });
  });

  it.each<[string, Partial<MockLogin>]>([
    [
      'was issued a little under five minutes ahead of the clock',
      { issuedAt: 290, expiresAt: 900 },
    ],
    ['was issued a little under ten minutes ago', { issuedAt: -590 }],
    ['names this client as its authorized party', { authorizedParty: 'client' }],
  ])('signs in when the ID token %s', async (_case, login) => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(idp, ada, login);
    const response = await signInThroughProvider(fx.api, CCI_HOST);
    expect(response.status).toBe(302);
    expect(locationOf(response)).toBe('/');
  });

  it.each<[string, (issuer: string) => string]>([
    ['a templated multi-tenant issuer', (issuer) => `${issuer}/{tenantid}/v2.0`],
    ['the issuer with a trailing slash', (issuer) => `${issuer}/`],
  ])('answers 401 when the discovery document names %s', async (_case, advertisedIssuer) => {
    const other = await MockOidcProvider.start([CCI_CLIENT], fx.clock, { advertisedIssuer });
    try {
      schoolCount += 1;
      const slug = `issuer-${String(schoolCount)}`;
      const school = await seedInstitution(fx.systemDb, { slug });
      await addProvider(fx, school, { issuer: other.issuer, client: CCI_CLIENT });
      const start = await getStart(fx.api, `${slug}.test.local`).expect(401);
      expect(bodyOf(start)).toEqual(OIDC_FAILED);
      expect(setCookiesOf(start)).toEqual([]);
      // The document was read, and nothing else: no keys, no token request.
      expect(other.requests).toEqual(['GET /.well-known/openid-configuration']);
    } finally {
      await other.close();
    }
  });

  it('logs each failure by its class, code and school, and no secret its cause holds', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const firstEntry = fx.app.logger.entries.length;
    const secrets = [CCI_CLIENT.clientSecret, ada.email];
    // A sign-in that succeeds, then four that fail. Each failure's cause holds the flow's own values: the expected
    // nonce, the ID token's claims, the provider's answer. None may reach the log, nor any value of the success.
    for (const [login, status] of [
      [{}, 302],
      [{ nonce: 'wrong' }, 401],
      [{ audience: 'other' }, 401],
      [{ signingKey: 'impostor' }, 401],
      [{ issuedAt: 3600, expiresAt: 4000 }, 401],
    ] satisfies [Partial<MockLogin>, number][]) {
      loginAs(idp, ada, login);
      const start = await getStart(fx.api, CCI_HOST).expect(302);
      const sealed = loginStateSecretsOf(fx, start);
      secrets.push(sealed.state, sealed.nonce, sealed.codeVerifier);
      secrets.push(loginStateCookieOf(start).value ?? '');
      const back = await authorize(authorizationUrlOf(start));
      await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start)).expect(status);
      // The same answer again: the provider refuses its spent code, with an error body.
      await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start)).expect(401);
    }
    secrets.push(...idp.issued);
    const logged = fx.app.logger.entries
      .slice(firstEntry)
      .map(({ text }) => text)
      .join('\n');
    for (const secret of secrets) {
      expect(logged).not.toContain(secret);
    }
    const school = `${FAILURE_LOG} at institution ${fx.cci.id}`;
    const spentCode = `${school}: ResponseBodyError (OAUTH_RESPONSE_BODY_ERROR)`;
    const failures = failuresLoggedSince(firstEntry);
    expect(failures.map((line) => line.replace(/ OidcService$/, ''))).toEqual([
      spentCode,
      `${school}: ClientError (OAUTH_JWT_CLAIM_COMPARISON_FAILED)`,
      spentCode,
      `${school}: ClientError (OAUTH_JWT_CLAIM_COMPARISON_FAILED)`,
      spentCode,
      `${school}: ClientError (OAUTH_INVALID_RESPONSE)`,
      spentCode,
      `${school}: OidcCheckFailed (OIDC_ID_TOKEN_ISSUED_IN_FUTURE)`,
      spentCode,
    ]);
  });
});
