// Sessions. The cookie carries a random token and the database keeps only its SHA-256, because the audit log copies
// whole rows. Sessions are institution-owned rows under row security, so another school cannot even see one.
// The guard gives the same 401 for every session it refuses, and signs the request in as the account.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { membershipIdOf } from './helpers/access';
import { bodyOf } from './helpers/app';
import {
  CCI_HOST,
  createMember,
  getMe,
  OAK_HOST,
  postSignIn,
  postSignOut,
  SESSION_COOKIE,
  sessionCookieOf,
  sessionTokenOf,
  setAccountStatus,
  setCookiesOf,
  setMembershipStatus,
  sha256,
  signIn,
  startAuthFixture,
  type AuthFixture,
} from './helpers/auth';
import { query } from './helpers/db';
import { ctxFor } from './helpers/tenancy';

const UNAUTHORIZED = { error: 'unauthorized', message: 'Unauthorized' };
const SESSION_SECONDS = 12 * 60 * 60;
const SESSION_MS = SESSION_SECONDS * 1000;
// 32 random bytes in base64url.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

describe('sessions', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  async function expectUnauthorized(host: string, cookieHeader?: string): Promise<void> {
    await getMe(fx.api, host, cookieHeader)
      .expect(401)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNAUTHORIZED);
      });
  }

  it('sets a host-only, http-only, secure, lax cookie that lasts 12 hours', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const response = await postSignIn(fx.api, CCI_HOST, ada.email, ada.password).expect(200);
    expect(setCookiesOf(response)).toHaveLength(1);
    const cookie = sessionCookieOf(response);
    // No Domain attribute: the browser sends the cookie back to this school's host alone. The __Host- prefix makes
    // the browser refuse the cookie otherwise, so another host under the same parent domain cannot set one.
    expect(cookie).toEqual({
      name: '__Host-vsid',
      value: cookie.value,
      maxAge: SESSION_SECONDS,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    expect(cookie.value).toMatch(TOKEN_PATTERN);
  });

  it('stores only a hash of the token, in the session and in the audit log', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    const token = sessionTokenOf(cookie);
    const sessions = await query(
      fx.testDb.adminUrl,
      'select token_hash, to_jsonb(s)::text as row from platform.session s where account_id = $1',
      [ada.id],
    );
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0]?.['token_hash']).toEqual(sha256(token));
    // Sessions are not audited row by row: no entry of either log is for a session, and none holds the token.
    const audit = await query(
      fx.testDb.adminUrl,
      `select table_name as "tableName", to_jsonb(e)::text as entry from audit.change_log e
       union all
       select table_name, to_jsonb(g)::text from audit.global_change_log g`,
    );
    expect(audit.rows.filter((entry) => entry['tableName'] === 'platform.session')).toEqual([]);
    const stored = JSON.stringify([sessions.rows[0]?.['row'], audit.rows]);
    const tokenBytes = Buffer.from(token, 'base64url');
    for (const form of [token, tokenBytes.toString('hex'), tokenBytes.toString('base64')]) {
      expect(stored).not.toContain(form);
    }
  });

  it('records when a session started and when it ends by the app clock', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const startedAt = fx.clock.now();
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select created_at as "createdAt", expires_at as "expiresAt" from platform.session where token_hash = $1',
      [sha256(sessionTokenOf(cookie))],
    );
    expect(rows).toEqual([
      { createdAt: startedAt, expiresAt: new Date(startedAt.getTime() + SESSION_MS) },
    ]);
  });

  it('issues a new token at every sign-in', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const first = await signIn(fx.api, CCI_HOST, ada);
    const second = await signIn(fx.api, CCI_HOST, ada);
    expect(second).not.toBe(first);
    await getMe(fx.api, CCI_HOST, first).expect(200);
    await getMe(fx.api, CCI_HOST, second).expect(200);
  });

  it('does not accept what the database stores as a cookie', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    const storedHash = sha256(sessionTokenOf(cookie));
    for (const encoding of ['base64url', 'hex'] as const) {
      await expectUnauthorized(CCI_HOST, `${SESSION_COOKIE}=${storedHash.toString(encoding)}`);
    }
  });

  // A host under the same parent domain, another school's for one, can set a cookie without the prefix that the
  // browser then sends here too. Only the prefixed cookie is read.
  it.each(['vsid', '__host-vsid', '__Secure-vsid'])(
    'does not read a session token from a cookie named %s',
    async (name) => {
      const ada = await createMember(fx, [fx.cci]);
      const other = await createMember(fx, [fx.cci]);
      const adaCookie = await signIn(fx.api, CCI_HOST, ada);
      const otherToken = sessionTokenOf(await signIn(fx.api, CCI_HOST, other));
      await expectUnauthorized(CCI_HOST, `${name}=${otherToken}`);
      // Sent first, beside the real cookie, it is still ignored.
      await getMe(fx.api, CCI_HOST, `${name}=${otherToken}; ${adaCookie}`)
        .expect(200)
        .expect((r) => {
          expect(bodyOf(r)).toMatchObject({ account: { id: ada.id } });
        });
    },
  );

  it('refuses in the database a session for an account that is not a member of the school', async () => {
    const oakOnly = await createMember(fx, [fx.oak]);
    const oakMembershipId = await membershipIdOf(fx, oakOnly, fx.oak);
    const now = fx.clock.now();
    await expect(
      fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
        trx
          .insertInto('platform.session')
          .values({
            institution_id: fx.cci.id,
            account_id: oakOnly.id,
            membership_id: oakMembershipId,
            token_hash: sha256('a token never issued'),
            account_epoch: '0',
            auth_method: 'password',
            created_at: now,
            expires_at: new Date(now.getTime() + SESSION_MS),
          })
          .execute(),
      ),
    ).rejects.toThrow(/violates foreign key constraint "session_of_member"/);
  });

  it('keeps a session invisible to every other institution in the database', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const cookie = await signIn(fx.api, CCI_HOST, dual);
    const tokenHash = sha256(sessionTokenOf(cookie));
    const visible = await Promise.all(
      [fx.cci, fx.oak].map((institution) =>
        fx.tenantDb.run(ctxFor(institution), (trx) =>
          trx
            .selectFrom('platform.session')
            .select('account_id')
            .where('token_hash', '=', tokenHash)
            .execute(),
        ),
      ),
    );
    expect(visible).toEqual([[{ account_id: dual.id }], []]);
    // Outside any institution no session shows at all.
    const global = await fx.systemDb.run((trx) =>
      trx.selectFrom('platform.session').select('id').execute(),
    );
    expect(global).toEqual([]);
    await expectUnauthorized(OAK_HOST, cookie);
  });

  it('records no audit entry when a session starts and ends', async () => {
    const ada = await createMember(fx, [fx.cci]);
    // The session row itself shows the start and the end, so the empty log below is not empty for want of writes.
    const sessionRows = async (): Promise<Record<string, unknown>[]> =>
      (
        await query(
          fx.testDb.adminUrl,
          'select revoked_at is not null as revoked from platform.session where account_id = $1',
          [ada.id],
        )
      ).rows;
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    expect(await sessionRows()).toEqual([{ revoked: false }]);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(204);
    expect(await sessionRows()).toEqual([{ revoked: true }]);
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select action, actor, new_row->>'revoked_at' is not null as revoked from audit.change_log
       where table_name = 'platform.session' and new_row->>'account_id' = $1 order by seq`,
      [ada.id],
    );
    expect(rows).toEqual([]);
  });

  it.each([
    ['no cookie', undefined],
    ['an empty session cookie', `${SESSION_COOKIE}=`],
    ['an unknown token', `${SESSION_COOKIE}=${'A'.repeat(43)}`],
    ['a token of the wrong length', `${SESSION_COOKIE}=${'A'.repeat(44)}`],
    ['a token with characters base64url never uses', `${SESSION_COOKIE}=${'+'.repeat(43)}`],
    ['other cookies only', 'theme=dark; lang=en'],
  ])('refuses me with %s', async (_case, cookieHeader) => {
    await expectUnauthorized(CCI_HOST, cookieHeader);
  });

  it('ends a session after 12 hours', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    fx.clock.advance(SESSION_MS - 1);
    await getMe(fx.api, CCI_HOST, cookie).expect(200);
    fx.clock.advance(1);
    await expectUnauthorized(CCI_HOST, cookie);
  });

  it('refuses a session once its account is disabled', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const cookie = await signIn(fx.api, CCI_HOST, ada);
    await setAccountStatus(fx, ada, 'disabled');
    await expectUnauthorized(CCI_HOST, cookie);
    await postSignOut(fx.api, CCI_HOST, cookie).expect(401);
  });

  it('refuses a session once its membership is suspended, at that school only', async () => {
    const dual = await createMember(fx, [fx.cci, fx.oak]);
    const cciCookie = await signIn(fx.api, CCI_HOST, dual);
    const oakCookie = await signIn(fx.api, OAK_HOST, dual);
    await setMembershipStatus(fx, dual, fx.cci, 'suspended');
    await expectUnauthorized(CCI_HOST, cciCookie);
    await getMe(fx.api, OAK_HOST, oakCookie).expect(200);
  });
});
