// A JSON body nested deeper than 32 levels is refused before validation, with the answer a malformed body gets, on
// every route: sign-in, which needs no session, and a route behind a session and a permission. A deeper body used to
// overflow the call stack while the request was validated: a 500. The depth is measured without recursion
// (json-depth.spec.ts).
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, signedInWith } from './helpers/access';
import { bodyOf } from './helpers/app';
import { CCI_HOST, SIGN_IN_PATH, startAuthFixture, type AuthFixture } from './helpers/auth';
import { CAMPUSES_PATH, campusApi, campusesOf, type CampusApi } from './helpers/custom-fields';

const BAD_REQUEST = { error: 'bad_request', message: 'Bad Request' };
const DEEP = 2_000;

/** Arrays nested the given number of levels, as JSON text. */
function arrays(levels: number): string {
  return `${'['.repeat(levels)}${']'.repeat(levels)}`;
}

describe('JSON bodies nested too deep', () => {
  let fx: AuthFixture;
  let cookie: string;
  let campuses: CampusApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    cookie = (
      await signedInWith(fx, {
        institution: fx.cci,
        host: CCI_HOST,
        permissions: ['platform.campus.manage'],
      })
    ).cookie;
    campuses = campusApi(fx.api, CCI_HOST, cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  const postJson = (path: string, text: string, withCookie: boolean): Test => {
    const test = fx.api.post(path).set('Host', CCI_HOST).set('Content-Type', 'application/json');
    return (withCookie ? test.set('Cookie', cookie) : test).send(text);
  };

  it('refuses a body 2,000 levels deep on sign-in, without a session, as malformed', async () => {
    for (const text of [
      `{"email":${arrays(DEEP)},"password":"x"}`,
      `{"email":"nobody@cci.test.local","password":"x","extra":${arrays(DEEP)}}`,
    ]) {
      const response = await postJson(SIGN_IN_PATH, text, false).expect(400);
      expect(bodyOf(response)).toEqual(BAD_REQUEST);
    }
    expect(fx.app.logger.textAt('error')).not.toContain('RangeError');
  });

  it('refuses a body 2,000 levels deep on a guarded route, and makes nothing', async () => {
    const text = `{"name":"Deep","timeZone":"UTC","customValues":{"zz":${arrays(DEEP)}}}`;
    const response = await postJson(CAMPUSES_PATH, text, true).expect(400);
    expect(bodyOf(response)).toEqual(BAD_REQUEST);
    expect(campusesOf(await campuses.list().expect(200))).toEqual([]);
    expect(fx.app.logger.textAt('error')).not.toContain('RangeError');
  });

  it('lets a body of 32 levels through to validation, and refuses 33', async () => {
    // The body, customValues and 30 arrays: 32 levels.
    const at = (levels: number): string =>
      `{"name":"Deep","timeZone":"UTC","customValues":{"zz":${arrays(levels)}}}`;
    const validated = await postJson(CAMPUSES_PATH, at(30), true).expect(400);
    expect(errorOf(validated).fields).toEqual({ 'customValues.zz': 'unknown_field' });
    const refused = await postJson(CAMPUSES_PATH, at(31), true).expect(400);
    expect(bodyOf(refused)).toEqual(BAD_REQUEST);
  });
});
