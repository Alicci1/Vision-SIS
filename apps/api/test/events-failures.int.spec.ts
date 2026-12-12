// Failed deliveries. A handler that throws, or runs past its time limit, rolls back with its delivery row; the event
// counts one failed attempt, with the error's code, and is tried again after a backoff, at most MAX_EVENT_ATTEMPTS
// times. The handlers that succeeded are never run again. Logs and failure records carry codes only.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { retryDelayMs } from '../src/platform/background/retry';
import { MAX_EVENT_ATTEMPTS } from '../src/platform/events/dispatcher';
import type { EventHandler } from '../src/platform/events/events.service';
import { PlannedFailure } from './helpers/background';
import { counting, EventsTestBed } from './helpers/events';
import { createCampus, ctxFor, insertCampus } from './helpers/tenancy';

// A time limit short enough for a test; the dispatcher's own is two minutes.
const SHORT_TIME_LIMIT_MS = 300;
const LEFTOVER_DELAY_MS = 100;
const SIBLING_HOLD_MS = 300;

/** An error class with a name the failure records cannot hold, as a bundler can make one. */
class Odd$Failure extends Error {}

/** A handler that fails on its first call and succeeds afterwards. */
function failOnce(): EventHandler {
  let failed = false;
  return async (): Promise<void> => {
    await Promise.resolve();
    if (!failed) {
      failed = true;
      throw new PlannedFailure();
    }
  };
}

/** A handler that counts its calls and always fails. */
function alwaysFails(): { calls: () => number; handle: EventHandler } {
  let calls = 0;
  return {
    calls: () => calls,
    handle: async (): Promise<void> => {
      calls += 1;
      await Promise.resolve();
      throw new PlannedFailure();
    },
  };
}

describe('failed deliveries', () => {
  let bed: EventsTestBed;

  beforeAll(async () => {
    bed = await EventsTestBed.start();
  });

  beforeEach(() => {
    bed.next();
  });

  afterAll(async () => {
    await bed.close();
  });

  it('does not rerun a subscriber after a crash mid-delivery', async () => {
    let aCalls = 0;
    bed.events.subscribe(bed.type, 'a', async () => {
      aCalls += 1;
      await Promise.resolve();
    });
    bed.events.subscribe(bed.type, 'b', failOnce());
    await bed.publish(bed.a);

    await bed.dispatcher.tick();
    expect(await bed.onlyEvent()).toMatchObject({
      dispatched_at: null,
      attempts: 1,
      last_error_code: 'planned_failure',
      next_attempt_at: new Date(bed.clock.now().getTime() + retryDelayMs(1)),
    });
    bed.clock.advance(retryDelayMs(1));
    await bed.dispatcher.tick();

    expect(aCalls).toBe(1);
    expect(await bed.deliveredTo()).toEqual(['a', 'b']);
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
  });

  it('waits for the backoff before trying a failed handler again', async () => {
    const handler = alwaysFails();
    bed.events.subscribe(bed.type, 'always-fails', handler.handle);
    await bed.publish(bed.a);
    await bed.dispatcher.tick();
    bed.clock.advance(retryDelayMs(1) - 1);
    await bed.dispatcher.tick();
    expect(handler.calls()).toBe(1);
    bed.clock.advance(1);
    await bed.dispatcher.tick();
    expect(handler.calls()).toBe(2);
    expect((await bed.onlyEvent()).next_attempt_at).toEqual(
      new Date(bed.clock.now().getTime() + retryDelayMs(2)),
    );
  });

  it('does not run a subscriber again after a dispatcher died having delivered to it', async () => {
    const first = counting();
    const second = counting();
    const stop = new AbortController();
    bed.events.subscribe(bed.type, 'first', async (ctx, event) => {
      await first.handle(ctx, event);
      // The process is told to stop while this handler runs: it finishes the handler, then delivers nothing more.
      stop.abort();
    });
    bed.events.subscribe(bed.type, 'second', second.handle);
    await bed.publish(bed.a);
    await bed.dispatcher.tick(stop.signal);
    expect([first.calls(), second.calls()]).toEqual([1, 0]);
    expect(await bed.deliveredTo()).toEqual(['first']);
    expect((await bed.onlyEvent()).dispatched_at).toBeNull();

    // A new process, with the same subscribers registered afresh.
    const restarted = bed.newWorker();
    restarted.events.subscribe(bed.type, 'first', first.handle);
    restarted.events.subscribe(bed.type, 'second', second.handle);
    await restarted.dispatcher.tick();
    expect([first.calls(), second.calls()]).toEqual([1, 1]);
    expect(await bed.deliveredTo()).toEqual(['first', 'second']);
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
  });

  it('delivers no further event once told to stop, after the handler in hand', async () => {
    const handler = counting();
    const stop = new AbortController();
    bed.events.subscribe(bed.type, 'stops-the-tick', async (ctx, event) => {
      await handler.handle(ctx, event);
      stop.abort();
    });
    await bed.publish(bed.a);
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick(stop.signal)).toMatchObject({ delivered: 1 });
    expect(handler.calls()).toBe(1);
    const events = await bed.outbox(bed.a);
    expect(events.map((event) => event.dispatched_at === null).sort()).toEqual([false, true]);
    expect(events.map((event) => event.attempts)).toEqual([0, 0]);
  });

  it(`leaves an event undelivered and visible after ${String(MAX_EVENT_ATTEMPTS)} failed attempts`, async () => {
    const handler = alwaysFails();
    bed.events.subscribe(bed.type, 'never-works', handler.handle);
    await bed.publish(bed.a);
    for (let attempt = 1; attempt <= MAX_EVENT_ATTEMPTS + 2; attempt += 1) {
      await bed.dispatcher.tick();
      bed.clock.advance(retryDelayMs(attempt));
    }
    expect(handler.calls()).toBe(MAX_EVENT_ATTEMPTS);
    expect(await bed.onlyEvent()).toMatchObject({
      attempts: MAX_EVENT_ATTEMPTS,
      dispatched_at: null,
      last_error_code: 'planned_failure',
    });
  });

  it("counts a handler's own unique violation as a failure, not as delivered", async () => {
    const name = `Taken ${String(Date.now())}`;
    await createCampus(bed.fx.tenantDb, ctxFor(bed.a), name);
    bed.events.subscribe(bed.type, 'duplicates-a-role', async (ctx) => {
      await bed.fx.tenantDb.run(ctx, async (trx) => {
        for (const roleName of [name, name.toUpperCase()]) {
          await trx
            .insertInto('platform.role')
            .values({ institution_id: ctx.institutionId, name: roleName })
            .execute();
        }
      });
    });
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick()).toMatchObject({
      delivered: 0,
      alreadyDelivered: 0,
      failed: 1,
    });
    expect(await bed.onlyEvent()).toMatchObject({ attempts: 1, last_error_code: '23505' });
    expect(await bed.deliveredTo()).toEqual([]);
  });

  it('never logs a payload or an error message, only the error code', async () => {
    const payloadMarker = 'payload-marker-5f1c';
    const messageMarker = 'message-marker-9a7e';
    bed.events.subscribe(bed.type, 'logs-nothing-private', async () => {
      await Promise.resolve();
      throw new PlannedFailure(messageMarker);
    });
    await bed.publish(bed.a, { note: payloadMarker });
    await bed.dispatcher.tick();
    const logged = bed.logger.allText();
    expect(logged).toContain('planned_failure');
    expect(logged).not.toContain(payloadMarker);
    expect(logged).not.toContain(messageMarker);
  });

  it('records no data an error carries in its code or name, and survives a code that cannot be read', async () => {
    const thrown: [unknown, string][] = [
      ['a thrown string with a name in it', 'unknown'],
      [null, 'unknown'],
      [{ code: '123-45-6789' }, 'Object'],
      [Object.assign(new Error('x'), { code: 'jane.doe' }), 'Error'],
      [Object.assign(new Error('x'), { name: 'Jane-Doe-1990-01-01' }), 'Error'],
      // A class name the database's code check refuses: recorded as unknown, so the attempt still counts.
      [new Odd$Failure('x'), 'unknown'],
      [
        {
          get code(): string {
            throw new Error('getter throws');
          },
        },
        'Object',
      ],
    ];
    for (const [value, code] of thrown) {
      bed.next();
      bed.events.subscribe(bed.type, 'throws-odd-values', async () => {
        await Promise.resolve();
        throw value;
      });
      await bed.publish(bed.a);
      expect(await bed.dispatcher.tick()).toMatchObject({ failed: 1 });
      expect(await bed.onlyEvent()).toMatchObject({ attempts: 1, last_error_code: code });
    }
  });

  it('fails a delivery whose handler left a run open inside one that ended, keeping none of its writes', async () => {
    const ledger = `ledger entry ${String(Date.now())}`;
    const leftover = `${ledger} left over`;
    const leftovers: Promise<unknown>[] = [];
    bed.events.subscribe(bed.type, 'two-services', async (ctx) => {
      // A service starts work it does not wait for, which joins at once and outlives the service's run.
      await bed.fx.tenantDb
        .run(ctx, async () => {
          const refresh = bed.fx.tenantDb.run(ctx, async (late) => {
            await sleep(LEFTOVER_DELAY_MS);
            await insertCampus(late, { institution_id: ctx.institutionId, name: leftover });
            throw new PlannedFailure();
          });
          leftovers.push(refresh.catch(() => undefined));
          await Promise.resolve();
        })
        .catch(() => undefined);
      // The handler shrugs every failure off and writes its ledger entry.
      await bed.fx.tenantDb
        .run(ctx, async (sibling) => {
          await insertCampus(sibling, { institution_id: ctx.institutionId, name: ledger });
          await sleep(SIBLING_HOLD_MS);
        })
        .catch(() => undefined);
    });
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 1 });
    await Promise.all(leftovers);
    expect(await bed.onlyEvent()).toMatchObject({ dispatched_at: null, attempts: 1 });
    expect(await bed.deliveredTo()).toEqual([]);
    expect(await bed.campusesNamed(ledger)).toBe(0);
    expect(await bed.campusesNamed(leftover)).toBe(0);
  });

  it('fails a handler that runs past its time limit, rolling back what it wrote', async () => {
    const limited = bed.newWorker({ runTimeLimitMs: SHORT_TIME_LIMIT_MS });
    const effect = `written before the hang ${String(Date.now())}`;
    let release: () => void = () => undefined;
    const never = new Promise<void>((resolve) => {
      release = resolve;
    });
    limited.events.subscribe(bed.type, 'hangs', async (ctx) => {
      await createCampus(bed.fx.tenantDb, ctx, effect);
      await never;
      // Woken after the limit: its transaction has ended, so this write is refused.
      await createCampus(bed.fx.tenantDb, ctx, `${effect} late`);
    });
    await bed.publish(bed.a, {}, limited.events);
    expect(await limited.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 1 });
    expect(await bed.onlyEvent()).toMatchObject({ attempts: 1, last_error_code: 'timeout' });
    expect(await bed.deliveredTo()).toEqual([]);
    expect(bed.logger.textAt('warn')).toMatch(/hangs: timeout/);
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(await bed.campusesNamed(effect)).toBe(0);
    expect(await bed.campusesNamed(`${effect} late`)).toBe(0);
  });
});
