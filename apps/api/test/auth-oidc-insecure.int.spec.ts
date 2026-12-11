// Without OIDC_ALLOW_INSECURE_ISSUER, an issuer served over plain HTTP is refused before any request reaches it, at
// the start and at the callback. Only tests turn the setting on, for the local mock provider.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bodyOf } from './helpers/app';
import { CCI_HOST, setCookiesOf, startAuthFixture, type AuthFixture } from './helpers/auth';
import { MockOidcProvider } from './helpers/mock-oidc-provider';
import {
  addProvider,
  CCI_CLIENT,
  expectLoginStateCleared,
  getCallback,
  getStart,
  LOGIN_STATE_LIFETIME_MS,
  OIDC_FAILED,
  sealedLoginStateHeader,
} from './helpers/oidc';

describe('single sign-on with a plain-HTTP issuer and the setting off', () => {
  let fx: AuthFixture;
  let idp: MockOidcProvider;

  beforeAll(async () => {
    fx = await startAuthFixture();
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

  it('refuses the start with 401 and never contacts the provider', async () => {
    const response = await getStart(fx.api, CCI_HOST).expect(401);
    expect(bodyOf(response)).toEqual(OIDC_FAILED);
    expect(setCookiesOf(response)).toEqual([]);
    expect(idp.requests).toEqual([]);
  });

  it('refuses the callback with 401 and never contacts the provider', async () => {
    const state = 'a-state';
    const cookie = sealedLoginStateHeader(
      fx,
      JSON.stringify({
        institutionId: fx.cci.id,
        state,
        nonce: 'a-nonce',
        codeVerifier: 'v'.repeat(43),
        expiresAt: new Date(fx.clock.now().getTime() + LOGIN_STATE_LIFETIME_MS).toISOString(),
      }),
    );
    const back = new URL(`${CCI_CLIENT.redirectUri}?code=a-code&state=${state}`);
    const response = await getCallback(fx.api, CCI_HOST, back, cookie).expect(401);
    expect(bodyOf(response)).toEqual(OIDC_FAILED);
    expectLoginStateCleared(response);
    expect(idp.requests).toEqual([]);
  });
});
