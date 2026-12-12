// Two dispatchers at once. Each handler runs once per event: a second dispatcher at the same event waits on the
// delivery row's unique key and is refused once the first commits. It waits no longer than its lock limit: an event
// another dispatcher is still delivering is skipped for this tick, with no failure counted, and the others go ahead.
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { counting, EventsTestBed } from './helpers/events';

// How long a slow handler holds its transaction, so a second dispatcher reaches the same event meanwhile.
const SLOW_HANDLER_SECONDS = 0.5;
// A lock limit short enough for a test; the dispatcher's own is five seconds.
const SHORT_LOCK_LIMIT_MS = 200;
const POLL_MS = 20;

describe('two dispatchers', () => {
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

  it('runs each handler once when two dispatchers run at the same time', async () => {
    const workers = [bed.newWorker(), bed.newWorker()];
    let calls = 0;
    for (const worker of workers) {
      worker.events.subscribe(bed.type, 'slow', async (ctx) => {
        calls += 1;
        // Joins the delivery's transaction, holding its delivery record uncommitted for a while.
        await bed.fx.tenantDb.run(ctx, async (trx) => {
          await sql`select pg_sleep(${SLOW_HANDLER_SECONDS})`.execute(trx);
        });
      });
    }
    await bed.publish(bed.a, {}, workers[0]?.events);
    const summaries = await Promise.all(workers.map((worker) => worker.dispatcher.tick()));
    expect(calls).toBe(1);
    expect(summaries.map((summary) => summary.delivered).sort()).toEqual([0, 1]);
    expect(summaries.map((summary) => summary.alreadyDelivered).sort()).toEqual([0, 1]);
    expect(await bed.deliveredTo()).toEqual(['slow']);
    expect(await bed.onlyEvent()).toMatchObject({
      attempts: 0,
      last_error_code: null,
      dispatched_at: bed.clock.now(),
    });
  });

  it('skips an event another dispatcher is still delivering, and delivers the other school event', async () => {
    const busy = bed.newWorker();
    const second = bed.newWorker({ lockTimeoutMs: SHORT_LOCK_LIMIT_MS });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const progress = { started: false };
    busy.events.subscribe(bed.type, 'held', async () => {
      progress.started = true;
      await gate;
    });
    const secondHeld = counting();
    second.events.subscribe(bed.type, 'held', secondHeld.handle);
    await bed.publish(bed.a, {}, busy.events);
    await bed.publish(bed.b, {}, busy.events);

    // The first dispatcher takes the first school's event, in the order it visits schools, and holds it.
    const busyTick = busy.dispatcher.tick();
    for (let waited = 0; !progress.started && waited < 5_000; waited += POLL_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    expect(progress.started).toBe(true);

    const summary = await second.dispatcher.tick();
    // One event was busy: whichever school's event the first dispatcher holds. The other one was delivered.
    expect(summary).toMatchObject({ delivered: 1, failed: 0, busy: 1 });
    expect(secondHeld.calls()).toBe(1);
    const attempts = [(await bed.onlyEvent(bed.a)).attempts, (await bed.onlyEvent(bed.b)).attempts];
    expect(attempts).toEqual([0, 0]);

    release();
    await busyTick;
    expect(await bed.deliveredTo(bed.a)).toEqual(['held']);
    expect(await bed.deliveredTo(bed.b)).toEqual(['held']);
  });
});
