import { createHmac } from 'node:crypto';
import type { Test } from 'supertest';
import { z } from 'zod';
import { assignRole, createRole, membershipIdOf, uniqueRoleName } from './access';
import { bodyOf } from './app';
import type { Api, AuthFixture, TestAccount } from './auth';
import { query } from './db';
import { ctxFor, type TestInstitution } from './tenancy';

export const ENROLL_PATH = '/api/v1/auth/mfa/enroll';
export const VERIFY_PATH = '/api/v1/auth/mfa/verify';
/** The guard's answer while a session still has to pass multi-factor sign-in. */
export const MFA_REQUIRED = { error: 'mfa_required', message: 'Multi-factor sign-in is required.' };
/** The one answer for every refused code. */
export const MFA_FAILED = { error: 'mfa_failed', message: 'Multi-factor sign-in failed.' };
/** The answer to enrolment once the account has confirmed one. */
export const MFA_ALREADY_ENROLLED = {
  error: 'mfa_already_enrolled',
  message: 'Multi-factor sign-in is already set up for this account.',
};
/** One time step of the codes. */
export const STEP_MS = 30_000;

// Written here apart from the app's code, so the tests check the app's codes against an independent copy of RFC 6238.
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BITS_PER_BASE32_CHARACTER = 5;
const BITS_PER_BYTE = 8;
const BYTE_MASK = 0xff;
// Wide enough for the at most 12 bits waiting between two bytes.
const PENDING_BITS_MASK = 0xffff;
const COUNTER_BYTES = 8;
const LOW_NIBBLE = 0x0f;
const WITHOUT_SIGN_BIT = 0x7fffffff;
const CODE_DIGITS = 6;
const CODE_MODULUS = 10 ** CODE_DIGITS;
// The steps whose codes the app accepts: this one and one either side.
const ACCEPTED_OFFSETS = [-1, 0, 1];

const enrolmentSchema = z.strictObject({ otpauthUrl: z.string(), secret: z.string() });
/** What enrolment shows the person. */
export type Enrolment = z.infer<typeof enrolmentSchema>;

const accountMfaSchema = z.object({
  secretEnc: z.string().nullable(),
  enrolledAt: z.date().nullable(),
  lastStep: z.number().nullable(),
});
/** An account's multi-factor columns as the superuser reads them. */
export type AccountMfa = z.infer<typeof accountMfaSchema>;

/** The bytes of an RFC 4648 base32 text without padding. */
function base32Bytes(text: string): Buffer {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of text) {
    const value = BASE32_ALPHABET.indexOf(character);
    if (value < 0) {
      throw new Error('Not base32');
    }
    buffer = ((buffer << BITS_PER_BASE32_CHARACTER) | value) & PENDING_BITS_MASK;
    bits += BITS_PER_BASE32_CHARACTER;
    if (bits >= BITS_PER_BYTE) {
      bits -= BITS_PER_BYTE;
      bytes.push((buffer >>> bits) & BYTE_MASK);
    }
  }
  return Buffer.from(bytes);
}

/** The 6-digit code of a base32 secret at a moment, or the given number of 30-second steps away from it. */
export function codeAt(secret: string, at: Date, stepsAway = 0): string {
  const counter = Buffer.alloc(COUNTER_BYTES);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / STEP_MS) + stepsAway));
  const mac = createHmac('sha1', base32Bytes(secret)).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & LOW_NIBBLE;
  const binary = mac.readUInt32BE(offset) & WITHOUT_SIGN_BIT;
  return String(binary % CODE_MODULUS).padStart(CODE_DIGITS, '0');
}

/** A 6-digit code the app must refuse at the moment: not the secret's code there, nor one step either side. */
export function wrongCodeAt(secret: string, at: Date): string {
  const accepted = new Set(ACCEPTED_OFFSETS.map((offset) => codeAt(secret, at, offset)));
  for (let n = 0; n <= accepted.size; n += 1) {
    const code = String(n).padStart(CODE_DIGITS, '0');
    if (!accepted.has(code)) {
      return code;
    }
  }
  throw new Error('Unreachable: more candidates than accepted codes');
}

/**
 * Sets whether the account's membership at the school requires multi-factor sign-in, as the app role: required, it
 * is assigned a new role that requires it; not required, its assignments of every such role are archived.
 */
export async function setMfaRequired(
  fx: AuthFixture,
  account: TestAccount,
  institution: TestInstitution,
  required = true,
): Promise<void> {
  if (required) {
    const roleId = await createRole(fx, institution, {
      name: uniqueRoleName('Requires MFA'),
      requiresMfa: true,
    });
    await assignRole(fx, { institution, account, roleId });
    return;
  }
  const membershipId = await membershipIdOf(fx, account, institution);
  await fx.tenantDb.run(ctxFor(institution), (trx) =>
    trx
      .updateTable('platform.role_assignment')
      .set({ archived_at: fx.clock.now() })
      .where('membership_id', '=', membershipId)
      .where('archived_at', 'is', null)
      .where('role_id', 'in', (eb) =>
        eb.selectFrom('platform.role').select('id').where('requires_mfa', '=', true),
      )
      .execute(),
  );
}

/** POST /auth/mfa/enroll at the given address with the given Cookie header, if any. */
export function postEnroll(api: Api, host: string, cookieHeader?: string): Test {
  const test = api.post(ENROLL_PATH).set('Host', host);
  return cookieHeader === undefined ? test : test.set('Cookie', cookieHeader);
}

/** POST /auth/mfa/verify with the given body at the given address, with the given Cookie header, if any. */
export function postVerifyBody(
  api: Api,
  host: string,
  cookieHeader: string | undefined,
  body: object,
): Test {
  const test = api.post(VERIFY_PATH).set('Host', host);
  return (cookieHeader === undefined ? test : test.set('Cookie', cookieHeader)).send(body);
}

/** POST /auth/mfa/verify { code } at the given address with the given Cookie header. */
export function postVerify(api: Api, host: string, cookieHeader: string, code: string): Test {
  return postVerifyBody(api, host, cookieHeader, { code });
}

/** Starts enrolment for the signed-in session, expecting 200, and returns what it shows. */
export async function enroll(api: Api, host: string, cookieHeader: string): Promise<Enrolment> {
  const response = await postEnroll(api, host, cookieHeader).expect(200);
  return enrolmentSchema.parse(bodyOf(response));
}

/**
 * Enrols the signed-in session's account and confirms it with the current code, then moves the clock to the next time
 * step, so that the next code is a new one.
 */
export async function enrollAndConfirm(
  fx: AuthFixture,
  host: string,
  cookieHeader: string,
): Promise<Enrolment> {
  const enrolment = await enroll(fx.api, host, cookieHeader);
  await postVerify(fx.api, host, cookieHeader, codeAt(enrolment.secret, fx.clock.now())).expect(
    204,
  );
  fx.clock.advance(STEP_MS);
  return enrolment;
}

/** The account's multi-factor columns, read as the superuser. */
export async function accountMfa(fx: AuthFixture, account: TestAccount): Promise<AccountMfa> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    `select mfa_secret_enc as "secretEnc", mfa_enrolled_at as "enrolledAt", mfa_last_step::int as "lastStep"
     from platform.account where id = $1`,
    [account.id],
  );
  return accountMfaSchema.parse(rows[0]);
}
