import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Response, Test } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';
import type { Tx } from '../../src/platform/db/types';
import { bodyOf } from './app';
import {
  cookieHeaderOf,
  createAccount,
  postSignIn,
  sha256,
  type AccountOptions,
  type Api,
  type AuthFixture,
  type TestAccount,
} from './auth';
import { query } from './db';
import { codeAt, enroll, postVerify, STEP_MS, type Enrolment } from './mfa';
import { ctxFor, TEST_ACTOR, type TestInstitution } from './tenancy';

export const SUPPORT_GRANTS_PATH = '/api/v1/support-grants';
export const PASSWORD_SETUP_PATH = '/api/v1/auth/password-setup';
export const HOUR_MS = 3_600_000;
/** How long a password setup token works. */
export const SETUP_LIFETIME_MS = 24 * HOUR_MS;
/** Every permission key Phase 0 defines, in code-point order: what the starter Institution administrator holds. */
export const ALL_KEYS = [
  'platform.audit.read',
  'platform.campus.manage',
  'platform.custom_field.manage',
  'platform.file.read',
  'platform.file.write',
  'platform.institution.manage',
  'platform.integration.manage',
  'platform.role.manage',
];
/**
 * What an operator holds under a live grant, in code-point order: every Phase 0 key but platform.institution.manage and
 * platform.role.manage, the two that decide who may enter the school, and platform.integration.manage, whose
 * credentials would outlast the grant.
 */
export const OPERATOR_KEYS = [
  'platform.audit.read',
  'platform.campus.manage',
  'platform.custom_field.manage',
  'platform.file.read',
  'platform.file.write',
];
/** The guard's answer to a request without a valid session. */
export const UNAUTHORIZED = { error: 'unauthorized', message: 'Unauthorized' };

const signInBodySchema = z.strictObject({ mfaRequired: z.boolean() });
const headersSchema = z.record(z.string(), z.union([z.string(), z.array(z.string())]));

/** Every header of a response but Date, which differs between any two responses. */
export function headersBesidesDate(response: Response): Record<string, string | string[]> {
  const headers: unknown = response.headers;
  return Object.fromEntries(
    Object.entries(headersSchema.parse(headers)).filter(([name]) => name !== 'date'),
  );
}

export const grantSchema = z.strictObject({
  id: z.uuid(),
  operatorEmail: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});
/** A support grant as the API shows it. */
export type GrantBody = z.infer<typeof grantSchema>;
export const grantListSchema = z.strictObject({ grants: z.array(grantSchema) });

/** An operator account and the authenticator it enrolled, once it has. */
export interface TestOperator extends TestAccount {
  enrolment: Enrolment | null;
}

/**
 * A new operator account: an account with a password whose operator flag the table's owner sets, recorded as
 * system:test. The app role cannot set the flag, and no command makes operators yet.
 */
export async function createOperator(
  fx: AuthFixture,
  options: AccountOptions = {},
): Promise<TestOperator> {
  const account = await createAccount(fx, options);
  await setOperator(fx, account, true);
  return { ...account, enrolment: null };
}

/** Runs fn in one transaction as the tables' owner, as the operator commands write, recorded as system:test. */
export async function asTableOwner<T>(fx: AuthFixture, fn: (trx: Tx) => Promise<T>): Promise<T> {
  return fx.superuserDb.run(
    async (trx) => {
      await sql`set local role visionsis_migrator`.execute(trx);
      return fn(trx);
    },
    { actor: TEST_ACTOR },
  );
}

/** Runs fn in one transaction of the institution's as the tables' owner, recorded as system:test. */
export async function asTableOwnerAt<T>(
  fx: AuthFixture,
  institution: TestInstitution,
  fn: (trx: Tx) => Promise<T>,
): Promise<T> {
  return fx.superuserTenantDb.run(ctxFor(institution), async (trx) => {
    await sql`set local role visionsis_migrator`.execute(trx);
    return fn(trx);
  });
}

/** Sets or clears the account's operator flag as the table's owner, recorded as system:test. */
export async function setOperator(
  fx: AuthFixture,
  account: TestAccount,
  isOperator: boolean,
): Promise<void> {
  await asTableOwner(fx, (trx) =>
    trx
      .updateTable('platform.account')
      .set({ is_operator: isOperator })
      .where('id', '=', account.id)
      .executeTakeFirstOrThrow(),
  );
}

/**
 * Stores a new password setup token for the account as the table's owner, as the operator commands write it (the app
 * role may not), valid for 24 hours from now by the app clock, and returns the token. Any other token is left as it is.
 */
export async function issueSetupToken(fx: AuthFixture, account: TestAccount): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const now = fx.clock.now();
  await asTableOwner(fx, (trx) =>
    trx
      .insertInto('platform.password_setup')
      .values({
        account_id: account.id,
        token_hash: sha256(token),
        created_at: now,
        expires_at: new Date(now.getTime() + SETUP_LIFETIME_MS),
      })
      .execute(),
  );
  return token;
}

/** The support grant routes, sent at one address with one session. */
export interface GrantApi {
  create(body: object): Test;
  list(): Test;
  revoke(id: string): Test;
}

/** The support grant routes at the host, sent with the Cookie header. */
export function grantApi(api: Api, host: string, cookie: string): GrantApi {
  const at = (test: Test): Test => test.set('Host', host).set('Cookie', cookie);
  return {
    create: (body) => at(api.post(SUPPORT_GRANTS_PATH)).send(body),
    list: () => at(api.get(SUPPORT_GRANTS_PATH)),
    revoke: (id) => at(api.delete(`${SUPPORT_GRANTS_PATH}/${id}`)),
  };
}

/** The grant a response carries. */
export function grantOf(response: { readonly body: unknown }): GrantBody {
  return grantSchema.parse(bodyOf(response));
}

/** Gives the operator a grant of the hours through the API, as the signed-in administrator, expecting 201. */
export async function giveGrant(
  grants: GrantApi,
  operator: TestAccount,
  hours: number,
): Promise<GrantBody> {
  return grantOf(await grants.create({ operatorEmail: operator.email, hours }).expect(201));
}

/**
 * Signs the operator in at the host with its password and passes multi-factor sign-in, enrolling first if it never
 * has. Moves the clock to the next code step afterwards. Returns the Cookie header of the verified session.
 */
export async function signInOperator(
  fx: AuthFixture,
  host: string,
  operator: TestOperator,
): Promise<string> {
  const response = await postSignIn(fx.api, host, operator.email, operator.password).expect(200);
  expect(signInBodySchema.parse(bodyOf(response))).toEqual({ mfaRequired: true });
  const cookie = cookieHeaderOf(response);
  operator.enrolment ??= await enroll(fx.api, host, cookie);
  await postVerify(fx.api, host, cookie, codeAt(operator.enrolment.secret, fx.clock.now())).expect(
    204,
  );
  fx.clock.advance(STEP_MS);
  return cookie;
}

const actorRowSchema = z.object({ action: z.string(), actor: z.string() });

/** The action and actor of every entry the school's audit log holds for one row, oldest first. */
export async function tenantEntries(
  fx: AuthFixture,
  table: string,
  rowId: string,
): Promise<z.infer<typeof actorRowSchema>[]> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    'select action, actor from audit.change_log where table_name = $1 and row_id = $2 order by seq',
    [table, rowId],
  );
  return z.array(actorRowSchema).parse(rows);
}

/** POST /auth/password-setup at the host with the body. */
export function postPasswordSetup(api: Api, host: string, body: object): Test {
  return api.post(PASSWORD_SETUP_PATH).set('Host', host).send(body);
}
