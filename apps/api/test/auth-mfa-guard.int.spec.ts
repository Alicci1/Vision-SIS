// When a session must pass multi-factor sign-in: its membership requires it (a stand-in until roles, Task 9), or its
// account has confirmed an enrolment, so a person who set up a second factor is asked for it at every school. The
// requirement is read again on every request. Until the session passes, the guard answers 403 mfa_required on every
// signed-in route except the ones marked for it: enrolment, verification and sign-out. The mark is on the route itself;
// the guard never reads the request's path to decide.
import { Controller, Get, HttpCode, HttpStatus, Module, UseGuards } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuthGuard } from '../src/platform/auth/auth.guard';
import { AuthModule } from '../src/platform/auth/auth.module';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  cookieHeaderOf,
  createMember,
  getMe,
  OAK_HOST,
  postSignIn,
  postSignOut,
  signIn,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import {
  codeAt,
  enroll,
  enrollAndConfirm,
  MFA_FAILED,
  MFA_REQUIRED,
  postVerify,
  setMfaRequired,
  wrongCodeAt,
} from './helpers/mfa';

const SIGNED_IN_PROBE_PATH = '/api/v1/probe/signed-in';
// Under the path of the MFA routes, but not marked: the guard must still ask.
const UNMARKED_MFA_PATH_PROBE = '/api/v1/auth/mfa/probe';
const signInBodySchema = z.strictObject({ mfaRequired: z.boolean() });

/** Signed-in routes of another kind than the auth routes, which exist only for these tests. */
@Controller()
class ProbeController {
  @Get('probe/signed-in')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  signedIn(): void {
    // Answers 204 once the guard lets the request through.
  }

  @Get('auth/mfa/probe')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  unmarked(): void {
    // Answers 204 once the guard lets the request through.
  }
}

@Module({ imports: [AuthModule], controllers: [ProbeController] })
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
class ProbeModule {}

describe('when multi-factor sign-in is required', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture([ProbeModule]);
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Signs in and returns the sign-in's mfaRequired and the Cookie header. */
  async function signInAt(
    host: string,
    account: TestAccount,
  ): Promise<{ readonly mfaRequired: boolean; readonly cookie: string }> {
    const response = await postSignIn(fx.api, host, account.email, account.password).expect(200);
    return {
      mfaRequired: signInBodySchema.parse(bodyOf(response)).mfaRequired,
      cookie: cookieHeaderOf(response),
    };
  }

  async function expectMfaRequired(host: string, cookie: string, path?: string): Promise<void> {
    const test =
      path === undefined
        ? getMe(fx.api, host, cookie)
        : fx.api.get(path).set('Host', host).set('Cookie', cookie);
    await test.expect(403).expect((r) => {
      expect(bodyOf(r)).toEqual(MFA_REQUIRED);
    });
  }

  it('asks a member whose membership requires it, at sign-in and on every signed-in route', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    const { mfaRequired, cookie } = await signInAt(CCI_HOST, ada);
    expect(mfaRequired).toBe(true);
    await expectMfaRequired(CCI_HOST, cookie);
    await expectMfaRequired(CCI_HOST, cookie, SIGNED_IN_PROBE_PATH);
    await enrollAndConfirm(fx, CCI_HOST, cookie);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await fx.api.get(SIGNED_IN_PROBE_PATH).set('Host', CCI_HOST).set('Cookie', cookie).expect(204);
  });

  it('lets an unverified session enrol, verify and sign out', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    const { secret } = await enroll(fx.api, CCI_HOST, cookie);
    // Reached and refused by the code check, not by the guard.
    await postVerify(fx.api, CCI_HOST, cookie, wrongCodeAt(secret, fx.clock.now()))
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(MFA_FAILED);
      });
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    await getMe(fx.api, CCI_HOST, cookie).expect(401);
  });

  it('asks on a route under the path of the MFA routes that is not marked', async () => {
    const ada = await createMember(fx, [fx.cci]);
    await setMfaRequired(fx, ada, fx.cci);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await expectMfaRequired(CCI_HOST, cookie, UNMARKED_MFA_PATH_PROBE);
    await expectMfaRequired(
      CCI_HOST,
      cookie,
      `${SIGNED_IN_PROBE_PATH}?next=/api/v1/auth/mfa/verify`,
    );
    await enrollAndConfirm(fx, CCI_HOST, cookie);
    await fx.api
      .get(UNMARKED_MFA_PATH_PROBE)
      .set('Host', CCI_HOST)
      .set('Cookie', cookie)
      .expect(204);
  });

  it('asks only at the school whose membership requires it, while the account has no enrolment', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    await setMfaRequired(fx, dual, fx.cci);
    const atOak = await signInAt(OAK_HOST, dual);
    expect(atOak.mfaRequired).toBe(false);
    await getMe(fx.api, OAK_HOST, atOak.cookie).expect(200);
    const atCci = await signInAt(CCI_HOST, dual);
    expect(atCci.mfaRequired).toBe(true);
    await expectMfaRequired(CCI_HOST, atCci.cookie);
  });

  it('asks an account that confirmed an enrolment at every school, required there or not', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const atCci = await signInAt(CCI_HOST, dual);
    expect(atCci.mfaRequired).toBe(false);
    // Set up of the person's own accord, where nothing requires it.
    const { secret } = await enrollAndConfirm(fx, CCI_HOST, atCci.cookie);
    const atOak = await signInAt(OAK_HOST, dual);
    expect(atOak.mfaRequired).toBe(true);
    await expectMfaRequired(OAK_HOST, atOak.cookie);
    const again = await signInAt(CCI_HOST, dual);
    expect(again.mfaRequired).toBe(true);
    await postVerify(fx.api, OAK_HOST, atOak.cookie, codeAt(secret, fx.clock.now())).expect(204);
    await getMe(fx.api, OAK_HOST, atOak.cookie).expect(200);
  });

  it('does not ask for an enrolment that was never confirmed', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await enroll(fx.api, CCI_HOST, cookie);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    const later = await signInAt(CCI_HOST, ada);
    expect(later.mfaRequired).toBe(false);
    await getMe(fx.api, CCI_HOST, later.cookie).expect(200);
  });

  it('asks an open session once its membership comes to require it, and stops when it no longer does', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    await setMfaRequired(fx, ada, fx.cci);
    await expectMfaRequired(CCI_HOST, cookie);
    await setMfaRequired(fx, ada, fx.cci, false);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
  });

  it('asks the other open sessions of an account once it confirms an enrolment', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const atCci = await signIn(fx.api, CCI_HOST, dual);
    const atOak = await signIn(fx.api, OAK_HOST, dual);
    const otherAtCci = await signIn(fx.api, CCI_HOST, dual);
    await enrollAndConfirm(fx, CCI_HOST, atCci);
    await getMe(fx.api, CCI_HOST, atCci).expect(200);
    await expectMfaRequired(OAK_HOST, atOak);
    await expectMfaRequired(CCI_HOST, otherAtCci);
  });

  it('does not carry a verification from one school to another', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    await setMfaRequired(fx, dual, fx.cci);
    await setMfaRequired(fx, dual, fx.oak);
    const atCci = await signIn(fx.api, CCI_HOST, dual);
    const atOak = await signIn(fx.api, OAK_HOST, dual);
    await enrollAndConfirm(fx, CCI_HOST, atCci);
    await getMe(fx.api, CCI_HOST, atCci).expect(200);
    await expectMfaRequired(OAK_HOST, atOak);
    // A CCI session's cookie is still refused at Oak's address, verified or not.
    await getMe(fx.api, OAK_HOST, atCci).expect(401);
  });
});
