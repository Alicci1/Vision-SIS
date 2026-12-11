import { createHash } from 'node:crypto';
import { parseSetCookie, type SetCookie } from 'cookie';
import type { Response, Test } from 'supertest';
import { z } from 'zod';
import type { Actor } from '../../src/platform/actor';
import type { AccountStatus } from '../../src/platform/auth/account.service';
import type { MembershipStatus } from '../../src/platform/auth/membership.service';
import { parseAccountId, type AccountId } from '../../src/platform/ids';
import type { Api, AuthFixture } from './auth-fixture';
import { ctxFor, TEST_ACTOR, type TestInstitution } from './tenancy';

// The fixture lives in its own file; every test imports it from here as before.
export { startAuthFixture, type Api, type AuthFixture } from './auth-fixture';

export const SIGN_IN_PATH = '/api/v1/auth/sign-in';
export const SIGN_OUT_PATH = '/api/v1/auth/sign-out';
export const ME_PATH = '/api/v1/auth/me';
export const CCI_HOST = 'cci.test.local';
export const OAK_HOST = 'oak.test.local';
/** A password no test account has. */
export const WRONG_PASSWORD = 'not the password';

/** The session cookie's name. __Host-: the browser keeps it only if Secure, Path=/ and without Domain. */
export const SESSION_COOKIE = '__Host-vsid';
const SESSION_COOKIE_PREFIX = `${SESSION_COOKIE}=`;
const setCookieHeadersSchema = z.array(z.string()).optional();

/** An invented person's sign-in account. */
export interface TestAccount {
  readonly id: AccountId;
  readonly email: string;
  /** The password the account was created with. Empty for an account without one. */
  readonly password: string;
}

export interface AccountOptions {
  /** An invented email unique in the test file is used when absent. */
  readonly email?: string;
  /** The account's password. Null for an account that has none set. */
  readonly password?: string | null;
  readonly status?: AccountStatus;
  /** Who the account's creation is recorded under. system:test when absent. */
  readonly actor?: Actor;
}

let accountCount = 0;

/** A new invented email and password, unique in this test file. */
function nextCredentials(): { readonly email: string; readonly password: string } {
  accountCount += 1;
  const n = String(accountCount);
  return { email: `person-${n}@example.test`, password: `invented password ${n}` };
}

/** An invented email, unique in this test file, that no account has. */
export function emailWithoutAccount(): string {
  return `nobody-${nextCredentials().email}`;
}

/**
 * Creates an account with an invented email. Through the superuser connection: the app role may not create
 * accounts, and no route does yet.
 */
export async function createAccount(
  fx: AuthFixture,
  options: AccountOptions = {},
): Promise<TestAccount> {
  const credentials = nextCredentials();
  const email = options.email ?? credentials.email;
  const password = options.password === undefined ? credentials.password : options.password;
  const passwordHash = password === null ? null : await fx.hasher.hash(password);
  const row = await fx.superuserDb.run(
    (trx) =>
      trx
        .insertInto('platform.account')
        .values({ email, password_hash: passwordHash, status: options.status ?? 'active' })
        .returning('id')
        .executeTakeFirstOrThrow(),
    { actor: options.actor ?? TEST_ACTOR },
  );
  return { id: parseAccountId(row.id), email, password: password ?? '' };
}

/** Makes the account a member of the institution, as the app role inside the institution's transaction. */
export async function addMembership(
  fx: AuthFixture,
  account: TestAccount,
  institution: TestInstitution,
  status: MembershipStatus = 'active',
): Promise<void> {
  await fx.tenantDb.run(ctxFor(institution), (trx) =>
    trx
      .insertInto('platform.membership')
      .values({ institution_id: institution.id, account_id: account.id, status })
      .execute(),
  );
}

/** A new account that is an active member of each institution given. */
export async function createMember(
  fx: AuthFixture,
  institutions: readonly TestInstitution[],
  options: AccountOptions = {},
): Promise<TestAccount> {
  const account = await createAccount(fx, options);
  for (const institution of institutions) {
    await addMembership(fx, account, institution);
  }
  return account;
}

/** Changes an account's status, and nothing else, as the app role through SystemDb, recorded as system:test. */
export async function setAccountStatus(
  fx: AuthFixture,
  account: TestAccount,
  status: AccountStatus,
): Promise<void> {
  await fx.systemDb.run(
    (trx) =>
      trx.updateTable('platform.account').set({ status }).where('id', '=', account.id).execute(),
    { actor: TEST_ACTOR },
  );
}

/** Changes a membership's status as the app role inside the institution's transaction. */
export async function setMembershipStatus(
  fx: AuthFixture,
  account: TestAccount,
  institution: TestInstitution,
  status: MembershipStatus,
): Promise<void> {
  await fx.tenantDb.run(ctxFor(institution), async (trx) => {
    const result = await trx
      .updateTable('platform.membership')
      .set({ status })
      .where('account_id', '=', account.id)
      .executeTakeFirstOrThrow();
    if (result.numUpdatedRows !== 1n) {
      throw new Error('Membership not found');
    }
  });
}

/** A sign-in request at the given school's address. */
export function postSignIn(api: Api, host: string, email: string, password: string): Test {
  return api.post(SIGN_IN_PATH).set('Host', host).send({ email, password });
}

/** Every Set-Cookie header of a response. */
export function setCookiesOf(response: Response): string[] {
  // The typings say string, but Node gives Set-Cookie as an array: checked rather than trusted.
  const headers: unknown = response.get('Set-Cookie');
  return setCookieHeadersSchema.parse(headers) ?? [];
}

/** The session cookie a response sets. Throws unless it sets exactly one. */
export function sessionCookieOf(response: Response): SetCookie {
  const cookies = setCookiesOf(response)
    .map((header) => parseSetCookie(header))
    .filter((cookie) => cookie.name === SESSION_COOKIE);
  const [cookie] = cookies;
  if (cookie === undefined || cookies.length !== 1) {
    throw new Error(`Expected one ${SESSION_COOKIE} cookie, got ${String(cookies.length)}`);
  }
  return cookie;
}

/** The Cookie request header that sends back the session cookie a response set. */
export function cookieHeaderOf(response: Response): string {
  return `${SESSION_COOKIE_PREFIX}${sessionCookieOf(response).value ?? ''}`;
}

/** Signs the account in at the given school's address and returns the Cookie header to send afterwards. */
export async function signIn(api: Api, host: string, account: TestAccount): Promise<string> {
  const response = await postSignIn(api, host, account.email, account.password).expect(200);
  return cookieHeaderOf(response);
}

/** The session token inside a Cookie header made by cookieHeaderOf. */
export function sessionTokenOf(cookieHeader: string): string {
  if (!cookieHeader.startsWith(SESSION_COOKIE_PREFIX)) {
    throw new Error('Not a session Cookie header');
  }
  return cookieHeader.slice(SESSION_COOKIE_PREFIX.length);
}

/** SHA-256 of a session token: what the database keeps in its place. */
export function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** GET /auth/me at the given address with the given Cookie header, if any. */
export function getMe(api: Api, host: string, cookieHeader?: string): Test {
  const test = api.get(ME_PATH).set('Host', host);
  return cookieHeader === undefined ? test : test.set('Cookie', cookieHeader);
}

/** POST /auth/sign-out at the given address with the given Cookie header, if any, and no body. */
export function postSignOut(api: Api, host: string, cookieHeader?: string): Test {
  const test = api.post(SIGN_OUT_PATH).set('Host', host);
  return cookieHeader === undefined ? test : test.set('Cookie', cookieHeader);
}
