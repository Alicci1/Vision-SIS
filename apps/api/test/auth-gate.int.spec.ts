// Sign-ins at many emails at once. A password attempt holds a pooled connection for its whole argon2 check, so the
// sign-in throttle lets only four attempts hold a transaction at once, and the others wait in memory without a
// connection. However many people sign in at the same moment, connections stay free for everyone else: a signed-in
// person's requests are answered, and no sign-in fails for want of a connection.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CCI_HOST,
  createMember,
  emailWithoutAccount,
  getMe,
  OAK_HOST,
  signIn,
  SIGN_IN_PATH,
  startAuthFixture,
  WRONG_PASSWORD,
  type AuthFixture,
} from './helpers/auth';
import { prepareBurst, type RawPost } from './helpers/raw-burst';

/** Attempts that may hold a throttle transaction at once: ATTEMPTS_AT_ONCE in sign-in-throttle.service.ts. */
const ATTEMPTS_AT_ONCE = 4;
const BURST = 100;
const LARGE_BURST = 200;
/** The pause between two requests of the signed-in person. */
const BYSTANDER_GAP_MS = 50;

/** One wrong sign-in at CCI for each of so many emails that have no account, so none of them is locked. */
function signInsAtNewEmails(count: number): RawPost[] {
  return Array.from({ length: count }, () => ({
    path: SIGN_IN_PATH,
    host: CCI_HOST,
    body: { email: emailWithoutAccount(), password: WRONG_PASSWORD },
  }));
}

/** Makes the request again and again, one at a time, until the other work is done. Its statuses, at least one. */
async function statusesUntil(
  work: Promise<unknown>,
  request: () => Promise<number>,
): Promise<number[]> {
  const progress = { done: false };
  const markDone = (): void => {
    progress.done = true;
  };
  void work.then(markDone, markDone);
  const statuses: number[] = [];
  do {
    statuses.push(await request());
    await sleep(BYSTANDER_GAP_MS);
  } while (!progress.done);
  return statuses;
}

describe('sign-ins at many emails at once', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture();
  });

  afterAll(async () => {
    await fx.close();
  });

  it('lets four sign-in attempts at most hold a transaction at once', async () => {
    const fire = await prepareBurst(fx.app, signInsAtNewEmails(BURST));
    const checksBefore = fx.hasher.verifications;
    fx.hasher.resetMostChecksAtOnce();
    const statuses = await fire();
    expect(statuses).toEqual(Array.from({ length: BURST }, () => 401));
    // No email here is locked, so each attempt makes its one check inside its throttle transaction: the most checks
    // under way at once is the most transactions in their check at once. Four, as many as argon2 has threads.
    expect(fx.hasher.verifications - checksBefore).toBe(BURST);
    expect(fx.hasher.mostChecksAtOnce).toBe(ATTEMPTS_AT_ONCE);
  });

  it('answers a signed-in person, and every sign-in, while many sign in at once', async () => {
    const watcher = await createMember(fx, [fx.oak]);
    const cookie = await signIn(fx.api, OAK_HOST, watcher);
    const fire = await prepareBurst(fx.app, signInsAtNewEmails(LARGE_BURST));
    const burst = fire();
    const watcherStatuses = await statusesUntil(
      burst,
      async () => (await getMe(fx.api, OAK_HOST, cookie)).status,
    );
    expect(await burst).toEqual(Array.from({ length: LARGE_BURST }, () => 401));
    expect(watcherStatuses).toEqual(watcherStatuses.map(() => 200));
  });
});
