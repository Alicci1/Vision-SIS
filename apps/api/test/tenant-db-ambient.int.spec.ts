// The ambient transaction: the event dispatcher and the job runner open a handler's transaction with runAsAmbient, and
// every TenantDb.run with that same context object inside it joins the transaction through a savepoint, so the
// handler's effects commit with its delivery record or its done status. Any other context opens its own transaction.
// Joined runs nest and must not overlap; a run that ends while a run inside it is still open breaks the transaction, so
// nothing of it commits. What happens once the transaction ends, and its limits: tenant-db-ambient-ends.int.spec.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isUniqueViolation } from '../src/platform/db/unique-violation';
import type { RequestContext } from '../src/platform/db/types';
import { insertRole, RoleNames, storedRoles as storedRolesOf } from './helpers/ambient';
import {
  PlannedFailure,
  startBackgroundFixture,
  transactionId,
  type BackgroundFixture,
} from './helpers/background';
import { ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

const ROLE_NAME_UNIQUE = 'role_name_unique';
const BROKEN = 'This transaction is broken: it cannot commit';
const NESTED_STILL_OPEN = 'A run ended while a run inside it was still open';
const LEFTOVER_DELAY_MS = 100;
const SIBLING_HOLD_MS = 300;

describe('TenantDb ambient transactions', () => {
  let fx: BackgroundFixture;
  let a: TestInstitution;
  let b: TestInstitution;
  const roleNames = new RoleNames('Ambient Role');

  function newRoleName(): string {
    return roleNames.next();
  }

  async function storedRoles(
    institution: TestInstitution,
    names: readonly string[],
  ): Promise<string[]> {
    return storedRolesOf(fx.tenantDb, institution, names);
  }

  beforeAll(async () => {
    fx = await startBackgroundFixture();
    a = await seedInstitution(fx.systemDb);
    b = await seedInstitution(fx.systemDb);
    await fx.tenantDb.run(ctxFor(b), (trx) =>
      insertRole(trx, ctxFor(b), 'Role of the other school'),
    );
  });

  afterAll(async () => {
    await fx.close();
  });

  it('joins a run with the same context object: its rows roll back with the outer transaction', async () => {
    const ctx = ctxFor(a);
    const name = newRoleName();
    let outerId = '';
    let joinedId = '';
    await expect(
      fx.tenantDb.runAsAmbient(ctx, async (trx) => {
        outerId = await transactionId(trx);
        await fx.tenantDb.run(ctx, async (joined) => {
          joinedId = await transactionId(joined);
          await insertRole(joined, ctx, name);
        });
        throw new Error('the outer transaction fails');
      }),
    ).rejects.toThrow('the outer transaction fails');
    expect(joinedId).toBe(outerId);
    expect(await storedRoles(a, [name])).toEqual([]);
  });

  it('commits a joined run with the outer transaction', async () => {
    const ctx = ctxFor(a);
    const name = newRoleName();
    await fx.tenantDb.runAsAmbient(ctx, async () => {
      await fx.tenantDb.run(ctx, (trx) => insertRole(trx, ctx, name));
    });
    expect(await storedRoles(a, [name])).toEqual([name]);
  });

  it('gives a run with another context its own transaction, which sees only its own institution', async () => {
    const ctx = ctxFor(a);
    const otherSchool = ctxFor(b);
    // Equal in every field, but another object: it is not the ambient context.
    const lookAlike: RequestContext = { ...ctx };
    const seen = await fx.tenantDb.runAsAmbient(ctx, async (trx) => {
      const outerId = await transactionId(trx);
      const other = await fx.tenantDb.run(otherSchool, async (inner) => ({
        id: await transactionId(inner),
        institutions: await inner
          .selectFrom('platform.role')
          .select('institution_id')
          .distinct()
          .execute(),
      }));
      const lookAlikeId = await fx.tenantDb.run(lookAlike, transactionId);
      return { outerId, other, lookAlikeId };
    });
    expect(seen.other.id).not.toBe(seen.outerId);
    expect(seen.other.institutions).toEqual([{ institution_id: b.id }]);
    expect(seen.lookAlikeId).not.toBe(seen.outerId);
  });

  it('leaves the outer transaction usable after a joined run whose error was caught', async () => {
    const ctx = ctxFor(a);
    const kept = newRoleName();
    const rolledBack = newRoleName();
    const after = newRoleName();
    let caught = false;
    await fx.tenantDb.runAsAmbient(ctx, async (trx) => {
      await insertRole(trx, ctx, kept);
      try {
        await fx.tenantDb.run(ctx, async (joined) => {
          await insertRole(joined, ctx, rolledBack);
          // The same name in another case: the unique index on lower(name) refuses it.
          await insertRole(joined, ctx, kept.toUpperCase());
        });
      } catch (error: unknown) {
        caught = isUniqueViolation(error, ROLE_NAME_UNIQUE);
      }
      await insertRole(trx, ctx, after);
    });
    expect(caught).toBe(true);
    expect(await storedRoles(a, [kept, rolledBack, after])).toEqual([kept, after].sort());
  });

  it('nests joined runs inside each other', async () => {
    const ctx = ctxFor(a);
    const outer = newRoleName();
    const inner = newRoleName();
    await fx.tenantDb.runAsAmbient(ctx, async () => {
      await fx.tenantDb.run(ctx, async (first) => {
        await insertRole(first, ctx, outer);
        await expect(
          fx.tenantDb.run(ctx, async (second) => {
            await insertRole(second, ctx, inner);
            throw new Error('the inner run fails');
          }),
        ).rejects.toThrow('the inner run fails');
      });
    });
    expect(await storedRoles(a, [outer, inner])).toEqual([outer]);
  });

  it('refuses joined runs of one context that overlap, rather than mixing their savepoints', async () => {
    const ctx = ctxFor(a);
    const first = newRoleName();
    const second = newRoleName();
    const results = await fx.tenantDb.runAsAmbient(ctx, async () =>
      Promise.allSettled([
        fx.tenantDb.run(ctx, (trx) => insertRole(trx, ctx, first)),
        fx.tenantDb.run(ctx, (trx) => insertRole(trx, ctx, second)),
      ]),
    );
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(await storedRoles(a, [first, second])).toEqual([first]);
  });

  it('breaks the transaction when a joined run ends while a run inside it is still open, so nothing commits', async () => {
    const ctx = ctxFor(a);
    const runnerRow = newRoleName();
    const leftover = newRoleName();
    const siblingFirst = newRoleName();
    const siblingSecond = newRoleName();
    let leftoverRun: Promise<unknown> = Promise.resolve();
    const outcomes: string[] = [];
    const outcomeOf = (error: unknown): string =>
      error instanceof Error ? error.message : 'not an error';
    await expect(
      fx.tenantDb.runAsAmbient(ctx, async (trx) => {
        await insertRole(trx, ctx, runnerRow);
        // A service, inside its own run, starts work it does not wait for; the work joins at once, nested, and outlives
        // the service's run.
        await fx.tenantDb
          .run(ctx, async () => {
            leftoverRun = fx.tenantDb.run(ctx, async (late) => {
              await sleep(LEFTOVER_DELAY_MS);
              await insertRole(late, ctx, leftover);
              throw new PlannedFailure();
            });
            leftoverRun.catch(() => undefined);
            await Promise.resolve();
          })
          .then(
            () => outcomes.push('service fulfilled'),
            (error: unknown) => outcomes.push(outcomeOf(error)),
          );
        // The handler shrugs that off and calls its next service while the left-over work is still open.
        await fx.tenantDb
          .run(ctx, async (sibling) => {
            await insertRole(sibling, ctx, siblingFirst);
            await sleep(SIBLING_HOLD_MS);
            await insertRole(sibling, ctx, siblingSecond);
          })
          .then(
            () => outcomes.push('sibling fulfilled'),
            (error: unknown) => outcomes.push(outcomeOf(error)),
          );
        return 'the handler returned normally';
      }),
    ).rejects.toThrow(BROKEN);
    await leftoverRun.catch(() => undefined);
    expect(outcomes).toEqual([NESTED_STILL_OPEN, BROKEN]);
    expect(await storedRoles(a, [runnerRow, leftover, siblingFirst, siblingSecond])).toEqual([]);
  });
});
