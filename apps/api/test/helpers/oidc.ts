import { parseSetCookie, type SetCookie } from 'cookie';
import { sql } from 'kysely';
import type { Response, Test } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';
import type { EnvSource } from '../../src/config/config';
import { Crypto } from '../../src/platform/crypto/crypto.service';
import { bodyOf } from './app';
import {
  CCI_HOST,
  OAK_HOST,
  setCookiesOf,
  type Api,
  type AuthFixture,
  type TestAccount,
} from './auth';
import { query } from './db';
import type { MockClient, MockLogin, MockOidcProvider } from './mock-oidc-provider';
import { ctxFor, type TestInstitution } from './tenancy';

export const OIDC_START_PATH = '/api/v1/auth/oidc/start';
export const OIDC_CALLBACK_PATH = '/api/v1/auth/oidc/callback';
/** The cookie that carries the sealed login state from the start to the callback. */
export const LOGIN_STATE_COOKIE = '__Host-vsoidc';
/** How long a login state lasts: ten minutes. */
export const LOGIN_STATE_LIFETIME_MS = 600_000;
/** Lets the API use the local mock provider, which serves plain HTTP. */
export const INSECURE_ISSUER_ENV: EnvSource = {
  NODE_ENV: 'test',
  OIDC_ALLOW_INSECURE_ISSUER: 'true',
};

export const OIDC_STATE_INVALID = {
  error: 'oidc_state_invalid',
  message: 'The single sign-on attempt is not valid. Start again.',
};
export const OIDC_NOT_CONFIGURED = {
  error: 'oidc_not_configured',
  message: 'Single sign-on is not set up for this institution.',
};
export const OIDC_FAILED = { error: 'oidc_failed', message: 'Single sign-on failed.' };
export const OIDC_EMAIL_UNVERIFIED = {
  error: 'oidc_email_unverified',
  message: 'The identity provider did not confirm an email address.',
};
export const OIDC_NO_ACCESS = {
  error: 'oidc_no_access',
  message: 'No account with access to this institution matches this sign-in.',
};

/** The callback URL of a school's address: where its provider client sends the browser back to. */
export function callbackUrlFor(host: string): string {
  return `https://${host}${OIDC_CALLBACK_PATH}`;
}

/** Invented clients, one per school, each registered with its school's callback URL. */
export const CCI_CLIENT: MockClient = {
  clientId: 'cci-client',
  clientSecret: 'invented-cci-client-secret-7f3a',
  redirectUri: callbackUrlFor(CCI_HOST),
};
export const OAK_CLIENT: MockClient = {
  clientId: 'oak-client',
  clientSecret: 'invented-oak-client-secret-2c9d',
  redirectUri: callbackUrlFor(OAK_HOST),
};

export interface ProviderInput {
  readonly issuer: string;
  readonly client: Pick<MockClient, 'clientId' | 'clientSecret'>;
  /** True when absent. */
  readonly enabled?: boolean;
  /** Archived at the given moment. Not archived when absent. */
  readonly archivedAt?: Date;
}

const countsSchema = z.object({
  accounts: z.number(),
  memberships: z.number(),
  sessions: z.number(),
});
/** How many accounts, memberships and sessions exist, at every school. */
export type RowCounts = z.infer<typeof countsSchema>;

/**
 * Adds a provider for the school as the table's owner, recorded as system:test, with its client secret sealed by the
 * app's own Crypto. Returns the row's id.
 */
export async function addProvider(
  fx: AuthFixture,
  institution: TestInstitution,
  input: ProviderInput,
): Promise<string> {
  // Resolved before the transaction opens: Crypto reads the school's key in a transaction of its own.
  const cipher = await fx.app.get(Crypto).forWriting(institution.id);
  const sealed = cipher.encrypt(input.client.clientSecret);
  return fx.superuserTenantDb.run(ctxFor(institution), async (trx) => {
    await sql`set local role visionsis_migrator`.execute(trx);
    const row = await trx
      .insertInto('platform.oidc_provider')
      .values({
        institution_id: institution.id,
        issuer: input.issuer,
        client_id: input.client.clientId,
        client_secret_enc: sealed,
        enabled: input.enabled ?? true,
        archived_at: input.archivedAt ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  });
}

/** Changes whether a provider is enabled or archived, as the table's owner, recorded as system:test. */
export async function updateProvider(
  fx: AuthFixture,
  institution: TestInstitution,
  id: string,
  change: { readonly enabled?: boolean; readonly archivedAt?: Date | null },
): Promise<void> {
  await fx.superuserTenantDb.run(ctxFor(institution), async (trx) => {
    await sql`set local role visionsis_migrator`.execute(trx);
    await trx
      .updateTable('platform.oidc_provider')
      .set({
        ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
        ...(change.archivedAt === undefined ? {} : { archived_at: change.archivedAt }),
      })
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  });
}

/** GET /auth/oidc/start at the given address. */
export function getStart(api: Api, host: string): Test {
  return api.get(OIDC_START_PATH).set('Host', host);
}

/** GET of the callback URL a provider sent the browser back to, at the given address, with the given Cookie header. */
export function getCallback(api: Api, host: string, callback: URL, cookieHeader?: string): Test {
  const test = api.get(`${callback.pathname}${callback.search}`).set('Host', host);
  return cookieHeader === undefined ? test : test.set('Cookie', cookieHeader);
}

/** The login-state cookies a response sets. */
export function loginStateCookiesOf(response: Response): SetCookie[] {
  return setCookiesOf(response)
    .map((header) => parseSetCookie(header))
    .filter((cookie) => cookie.name === LOGIN_STATE_COOKIE);
}

/** The one login-state cookie a response sets. Throws unless it sets exactly one. */
export function loginStateCookieOf(response: Response): SetCookie {
  const [cookie, ...others] = loginStateCookiesOf(response);
  if (cookie === undefined || others.length > 0) {
    throw new Error(`Expected one ${LOGIN_STATE_COOKIE} cookie`);
  }
  return cookie;
}

/** The Cookie request header that sends back the login-state cookie a start response set. */
export function loginStateHeaderOf(response: Response): string {
  return `${LOGIN_STATE_COOKIE}=${loginStateCookieOf(response).value ?? ''}`;
}

/** Expects the response to tell the browser to drop the login-state cookie, with the cookie's own attributes. */
export function expectLoginStateCleared(response: Response): void {
  expect(loginStateCookieOf(response)).toEqual({
    name: LOGIN_STATE_COOKIE,
    value: '',
    maxAge: 0,
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  });
}

/** Where a redirect response sends the browser. Throws for a response without a Location header. */
export function locationOf(response: Response): string {
  const location: unknown = response.headers['location'];
  return z.string().parse(location);
}

/** The provider's authorization URL a start response redirects to. */
export function authorizationUrlOf(response: Response): URL {
  return new URL(locationOf(response));
}

/** Follows the provider's authorization endpoint, as the browser does, and returns where it sends the browser back. */
export async function authorize(authorizationUrl: URL): Promise<URL> {
  const answer = await fetch(authorizationUrl, { redirect: 'manual' });
  const location = answer.headers.get('location');
  if (answer.status !== 302 || location === null) {
    throw new Error(`The provider refused the authorization request: ${String(answer.status)}`);
  }
  return new URL(location);
}

/** A sign-in through the provider at the given address, as a browser makes it. Returns the callback's response. */
export async function signInThroughProvider(api: Api, host: string): Promise<Response> {
  const start = await getStart(api, host).expect(302);
  const back = await authorize(authorizationUrlOf(start));
  return getCallback(api, host, back, loginStateHeaderOf(start));
}

/** The JSON the API sealed in a start response's login-state cookie, opened with the app's own Crypto. */
export function openLoginState(fx: AuthFixture, response: Response): unknown {
  const value: unknown = JSON.parse(
    fx.app.get(Crypto).decryptGlobal(loginStateCookieOf(response).value ?? ''),
  );
  return value;
}

/** A Cookie header carrying the given text as the login state, sealed as the API seals one. */
export function sealedLoginStateHeader(fx: AuthFixture, text: string): string {
  return `${LOGIN_STATE_COOKIE}=${fx.app.get(Crypto).encryptGlobal(text)}`;
}

/** How many accounts, memberships and sessions exist, read as the superuser. */
export async function rowCounts(fx: AuthFixture): Promise<RowCounts> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    `select (select count(*) from platform.account)::int as accounts,
       (select count(*) from platform.membership)::int as memberships,
       (select count(*) from platform.session)::int as sessions`,
  );
  return countsSchema.parse(rows[0]);
}

/** The provider's next sign-ins are the account, with its email verified, unless the login says otherwise. */
export function loginAs(
  idp: MockOidcProvider,
  account: TestAccount,
  login: Partial<MockLogin> = {},
): void {
  idp.setLogin({
    subject: `subject-${account.id}`,
    email: account.email,
    emailVerified: true,
    ...login,
  });
}

/** Expects the refusal, a cleared login state and no session cookie, and that no row was created since before. */
export async function expectRefused(
  fx: AuthFixture,
  response: Response,
  expected: { readonly status: number; readonly body: object; readonly before: RowCounts },
): Promise<void> {
  expect(response.status).toBe(expected.status);
  expect(bodyOf(response)).toEqual(expected.body);
  expect(setCookiesOf(response)).toHaveLength(1);
  expectLoginStateCleared(response);
  expect(await rowCounts(fx)).toEqual(expected.before);
}

const loginStateSecretsSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
});

/** The state, nonce and PKCE verifier sealed in a start response's login-state cookie. */
export function loginStateSecretsOf(
  fx: AuthFixture,
  response: Response,
): z.infer<typeof loginStateSecretsSchema> {
  return loginStateSecretsSchema.parse(openLoginState(fx, response));
}
