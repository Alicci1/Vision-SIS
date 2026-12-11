// What single sign-on refuses, and that a refusal starts no session, creates nothing and always clears the login
// state. ID tokens the provider makes wrongly are in auth-oidc-tokens.int.spec.ts. The provider is the local mock (not
// verified against the live vendors).
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  OAK_HOST,
  setAccountStatus,
  setCookiesOf,
  setMembershipStatus,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { MockOidcProvider, unreachableIssuer, type MockLogin } from './helpers/mock-oidc-provider';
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
  loginStateHeaderOf,
  OAK_CLIENT,
  OIDC_EMAIL_UNVERIFIED,
  OIDC_FAILED,
  OIDC_NO_ACCESS,
  OIDC_NOT_CONFIGURED,
  OIDC_STATE_INVALID,
  rowCounts,
  sealedLoginStateHeader,
  signInThroughProvider,
  updateProvider,
  type RowCounts,
} from './helpers/oidc';
import { seedInstitution, type TestInstitution } from './helpers/tenancy';

describe('single sign-on refusals', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;
  let schoolCount = 0;

  beforeAll(async () => {
    fx = await startAuthFixture([], { env: INSECURE_ISSUER_ENV });
    idp = await MockOidcProvider.start([CCI_CLIENT, OAK_CLIENT], fx.clock);
    await addProvider(fx, fx.cci, { issuer: idp.issuer, client: CCI_CLIENT });
    await addProvider(fx, fx.oak, { issuer: idp.issuer, client: OAK_CLIENT });
  });

  afterAll(async () => {
    try {
      await fx.close();
    } finally {
      await idp.close();
    }
  });

  function loginAs(account: TestAccount, login: Partial<MockLogin> = {}): void {
    idp.setLogin({
      subject: `subject-${account.id}`,
      email: account.email,
      emailVerified: true,
      ...login,
    });
  }

  /** A new school with its own address, and its host. */
  async function newSchool(): Promise<{ school: TestInstitution; host: string }> {
    schoolCount += 1;
    const slug = `refusal-${String(schoolCount)}`;
    return { school: await seedInstitution(fx.systemDb, { slug }), host: `${slug}.test.local` };
  }

  /** Expects the answer, a cleared login state and no session cookie, and that nothing was created. */
  async function expectRefusal(
    response: Response,
    status: number,
    body: object,
    before: RowCounts,
  ): Promise<void> {
    expect(response.status).toBe(status);
    expect(bodyOf(response)).toEqual(body);
    expect(setCookiesOf(response)).toHaveLength(1);
    expectLoginStateCleared(response);
    expect(await rowCounts(fx)).toEqual(before);
  }

  describe('the login state', () => {
    /** A start at CCI and the provider's answer, ready for the callback. */
    async function startedAtCci(): Promise<{ back: URL; cookie: string; state: string }> {
      const ada = await createMember(fx, [fx.cci]);
      loginAs(ada);
      const start = await getStart(fx.api, CCI_HOST).expect(302);
      const back = await authorize(authorizationUrlOf(start));
      return {
        back,
        cookie: loginStateHeaderOf(start),
        state: back.searchParams.get('state') ?? '',
      };
    }

    it.each<[string, (cookie: string, state: string) => string | undefined]>([
      ['is missing', () => undefined],
      ['does not decrypt', () => `${LOGIN_STATE_COOKIE}=v1.bm90.c2VhbGVk`],
      ['is sealed text that is not JSON', () => sealedLoginStateHeader(fx, 'not json')],
      [
        'is JSON of the wrong shape',
        (_c, state) => sealedLoginStateHeader(fx, JSON.stringify({ state })),
      ],
      [
        'names another school',
        (_c, state) =>
          sealedLoginStateHeader(
            fx,
            JSON.stringify({
              institutionId: fx.oak.id,
              state,
              nonce: 'n',
              codeVerifier: 'v'.repeat(43),
              expiresAt: new Date(fx.clock.now().getTime() + LOGIN_STATE_LIFETIME_MS).toISOString(),
            }),
          ),
      ],
    ])('is refused when the login-state cookie %s', async (_case, cookieFor) => {
      const { back, cookie, state } = await startedAtCci();
      const before = await rowCounts(fx);
      const tokenRequests = idp.count('/token');
      const response = await getCallback(fx.api, CCI_HOST, back, cookieFor(cookie, state));
      await expectRefusal(response, 400, OIDC_STATE_INVALID, before);
      expect(idp.count('/token')).toBe(tokenRequests);
    });

    it('refuses a login state ten minutes old, and takes one a moment younger', async () => {
      const late = await startedAtCci();
      fx.clock.advance(LOGIN_STATE_LIFETIME_MS);
      const before = await rowCounts(fx);
      const response = await getCallback(fx.api, CCI_HOST, late.back, late.cookie);
      await expectRefusal(response, 400, OIDC_STATE_INVALID, before);
      const inTime = await startedAtCci();
      fx.clock.advance(LOGIN_STATE_LIFETIME_MS - 1);
      await getCallback(fx.api, CCI_HOST, inTime.back, inTime.cookie).expect(302);
    });

    it("refuses another school's login state and provider answer at CCI's address", async () => {
      const ada = await createMember(fx, [fx.cci, fx.oak]);
      loginAs(ada);
      const oakStart = await getStart(fx.api, OAK_HOST).expect(302);
      const oakBack = await authorize(authorizationUrlOf(oakStart));
      const before = await rowCounts(fx);
      const tokenRequests = idp.count('/token');
      const response = await getCallback(fx.api, CCI_HOST, oakBack, loginStateHeaderOf(oakStart));
      await expectRefusal(response, 400, OIDC_STATE_INVALID, before);
      expect(idp.count('/token')).toBe(tokenRequests);
      // The same answer brought to Oak's address signs in there.
      await getCallback(fx.api, OAK_HOST, oakBack, loginStateHeaderOf(oakStart)).expect(302);
    });

    it('refuses a callback with a parameter it does not know, and still clears the login state', async () => {
      const { back, cookie } = await startedAtCci();
      back.searchParams.set('unexpected', '1');
      const response = await getCallback(fx.api, CCI_HOST, back, cookie).expect(400);
      expect(bodyOf(response)).toMatchObject({ error: 'validation_failed' });
      expectLoginStateCleared(response);
    });
  });

  it('answers 401 when a callback is replayed and the provider refuses its spent code', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada);
    const start = await getStart(fx.api, CCI_HOST).expect(302);
    const back = await authorize(authorizationUrlOf(start));
    await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start)).expect(302);
    const before = await rowCounts(fx);
    const replay = await getCallback(fx.api, CCI_HOST, back, loginStateHeaderOf(start));
    await expectRefusal(replay, 401, OIDC_FAILED, before);
  });

  it('answers 401 when the provider cannot be reached', async () => {
    const { school, host } = await newSchool();
    await addProvider(fx, school, { issuer: await unreachableIssuer(), client: CCI_CLIENT });
    const start = await getStart(fx.api, host).expect(401);
    expect(bodyOf(start)).toEqual(OIDC_FAILED);
  });

  it('refuses an issuer that points at a discovery document, before any request', async () => {
    const { school, host } = await newSchool();
    await addProvider(fx, school, {
      issuer: `${idp.issuer}/.well-known/openid-configuration`,
      client: CCI_CLIENT,
    });
    const requests = idp.requests.length;
    expect(bodyOf(await getStart(fx.api, host).expect(401))).toEqual(OIDC_FAILED);
    expect(idp.requests).toHaveLength(requests);
  });

  it.each<[string, { readonly enabled?: boolean; readonly archivedAt?: Date } | null]>([
    ['has no provider', null],
    ['has only a disabled provider', { enabled: false }],
    ['has only an archived provider', { archivedAt: new Date('2026-12-01T00:00:00Z') }],
  ])('answers 404 at a school that %s', async (_case, provider) => {
    const { school, host } = await newSchool();
    if (provider !== null) {
      await addProvider(fx, school, { issuer: idp.issuer, client: CCI_CLIENT, ...provider });
    }
    const requests = idp.requests.length;
    expect(bodyOf(await getStart(fx.api, host).expect(404))).toEqual(OIDC_NOT_CONFIGURED);
    // A callback with a login state the school's address would accept: the provider is still not found.
    const state = 'a-state-for-this-school';
    const cookie = sealedLoginStateHeader(
      fx,
      JSON.stringify({
        institutionId: school.id,
        state,
        nonce: 'a-nonce',
        codeVerifier: 'v'.repeat(43),
        expiresAt: new Date(fx.clock.now().getTime() + LOGIN_STATE_LIFETIME_MS).toISOString(),
      }),
    );
    const back = new URL(`https://${host}/api/v1/auth/oidc/callback?code=a-code&state=${state}`);
    const before = await rowCounts(fx);
    await expectRefusal(
      await getCallback(fx.api, host, back, cookie),
      404,
      OIDC_NOT_CONFIGURED,
      before,
    );
    expect(idp.requests).toHaveLength(requests);
  });

  it('answers 404 once the provider is disabled between the start and the callback', async () => {
    const { school, host } = await newSchool();
    const id = await addProvider(fx, school, { issuer: idp.issuer, client: CCI_CLIENT });
    const start = await getStart(fx.api, host).expect(302);
    await updateProvider(fx, school, id, { enabled: false });
    const state = authorizationUrlOf(start).searchParams.get('state') ?? '';
    const back = new URL(`https://${host}/api/v1/auth/oidc/callback?code=a-code&state=${state}`);
    const before = await rowCounts(fx);
    const response = await getCallback(fx.api, host, back, loginStateHeaderOf(start));
    await expectRefusal(response, 404, OIDC_NOT_CONFIGURED, before);
  });

  it('answers 403 for a disabled account and for a suspended membership', async () => {
    const disabled = await createMember(fx, [fx.cci]);
    await setAccountStatus(fx, disabled, 'disabled');
    loginAs(disabled);
    let before = await rowCounts(fx);
    await expectRefusal(await signInThroughProvider(fx.api, CCI_HOST), 403, OIDC_NO_ACCESS, before);
    const suspended = await createMember(fx, [fx.cci]);
    await setMembershipStatus(fx, suspended, fx.cci, 'suspended');
    loginAs(suspended);
    before = await rowCounts(fx);
    await expectRefusal(await signInThroughProvider(fx.api, CCI_HOST), 403, OIDC_NO_ACCESS, before);
  });

  it('answers 403 for an email with a control character, which no account can have', async () => {
    const ada = await createMember(fx, [fx.cci]);
    loginAs(ada, { email: `${ada.email.slice(0, 3)}\u0000${ada.email.slice(3)}` });
    const before = await rowCounts(fx);
    await expectRefusal(await signInThroughProvider(fx.api, CCI_HOST), 403, OIDC_NO_ACCESS, before);
  });

  it('answers 403 for an unverified email before looking for the account', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setAccountStatus(fx, ada, 'disabled');
    loginAs(ada, { emailVerified: false });
    const before = await rowCounts(fx);
    const response = await signInThroughProvider(fx.api, CCI_HOST);
    await expectRefusal(response, 403, OIDC_EMAIL_UNVERIFIED, before);
  });
});
