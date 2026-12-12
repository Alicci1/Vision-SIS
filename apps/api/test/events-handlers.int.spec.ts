// Which handlers an event has. publish records the handlers subscribed to the event's type in the publishing process,
// and the event is dispatched once each of them has a delivery row. A worker that lacks one of them (an older release
// during a roll-out, or every worker after a roll-back) delivers the ones it has and leaves the event, reporting it once.
// It never reads again an event it can make no progress on, so such events cannot fill its batch and hold back newer
// ones; an event whose handlers all have delivery rows is still marked dispatched.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { counting, EventsTestBed } from './helpers/events';
import { ctxFor } from './helpers/tenancy';

// Fewer than the events a test leaves undeliverable, so they would fill a batch if they were read.
const SMALL_BATCH = 2;
const UNDELIVERABLE_EVENTS = 3;

describe('the handlers of an event', () => {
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

  it('fixes the subscribers at publish: a handler subscribed later does not receive an earlier event', async () => {
    const early = counting();
    bed.events.subscribe(bed.type, 'early', early.handle);
    await bed.publish(bed.a);
    const late = counting();
    bed.events.subscribe(bed.type, 'late', late.handle);
    await bed.dispatcher.tick();
    expect([early.calls(), late.calls()]).toEqual([1, 0]);
    expect(await bed.deliveredTo()).toEqual(['early']);
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
  });

  it('leaves an event for a worker that has every recorded handler, without marking it dispatched early', async () => {
    const older = bed.newWorker();
    const newer = bed.newWorker();
    const olderNotify = counting();
    const newerNotify = counting();
    const ledger = counting();
    older.events.subscribe(bed.type, 'notify', olderNotify.handle);
    newer.events.subscribe(bed.type, 'notify', newerNotify.handle);
    newer.events.subscribe(bed.type, 'post-ledger', ledger.handle);
    await bed.publish(bed.a, { note: 'payload-marker-77aa' }, newer.events);

    expect(await older.dispatcher.tick()).toMatchObject({ delivered: 1, failed: 0 });
    expect(await older.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 0 });
    expect(await bed.onlyEvent()).toMatchObject({ dispatched_at: null, attempts: 0 });
    expect(await bed.deliveredTo()).toEqual(['notify']);
    // Once per event, with its type and the handler's name, never the payload.
    const warnings = bed.logger.textAt('warn');
    expect(warnings.match(/post-ledger/g)).toHaveLength(1);
    expect(warnings).toContain(bed.type);
    expect(warnings).not.toContain('payload-marker-77aa');

    expect(await newer.dispatcher.tick()).toMatchObject({ delivered: 1, failed: 0 });
    expect([olderNotify.calls(), newerNotify.calls(), ledger.calls()]).toEqual([1, 0, 1]);
    expect(await bed.deliveredTo()).toEqual(['notify', 'post-ledger']);
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
  });

  it('never reads a dispatched event again, so it cannot take the place of a newer one', async () => {
    const oneAtATime = bed.newWorker({ eventsPerTick: 1 });
    const handler = counting();
    oneAtATime.events.subscribe(bed.type, 'one-at-a-time', handler.handle);
    await bed.publish(bed.a, {}, oneAtATime.events);
    await oneAtATime.dispatcher.tick();
    bed.clock.advance(1);
    await bed.publish(bed.a, {}, oneAtATime.events);
    expect(await oneAtATime.dispatcher.tick()).toMatchObject({ delivered: 1 });
    expect(handler.calls()).toBe(2);
    expect((await bed.outbox(bed.a)).map((event) => event.dispatched_at !== null)).toEqual([
      true,
      true,
    ]);
  });

  it('never lets events it cannot finish fill its batch: a newer event it can deliver goes on the next tick', async () => {
    const older = bed.newWorker({ eventsPerTick: SMALL_BATCH });
    const newer = bed.newWorker();
    const deliverableType = `${bed.type}.deliverable`;
    const notify = counting();
    older.events.subscribe(deliverableType, 'notify', notify.handle);
    newer.events.subscribe(bed.type, 'post-ledger', counting().handle);
    // More events than one batch, each with only a handler the older worker lacks.
    for (let i = 0; i < UNDELIVERABLE_EVENTS; i += 1) {
      await bed.publish(bed.a, { i }, newer.events);
      bed.clock.advance(1);
    }
    await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      older.events.publish(trx, { type: deliverableType, payload: {} }),
    );

    expect(await older.dispatcher.tick()).toMatchObject({ delivered: 1, failed: 0 });
    expect(notify.calls()).toBe(1);
    // Every undeliverable event is reported once, a batch at a time, and nothing about it changes.
    await older.dispatcher.tick();
    await older.dispatcher.tick();
    expect(bed.logger.textAt('warn').match(/post-ledger/g)).toHaveLength(UNDELIVERABLE_EVENTS);
    const left = await bed.outbox(bed.a);
    expect(left).toHaveLength(UNDELIVERABLE_EVENTS);
    expect(left.every((event) => event.dispatched_at === null && event.attempts === 0)).toBe(true);
  });

  it('marks dispatched an event whose handlers all have delivery rows, even one its worker lacks', async () => {
    const older = bed.newWorker();
    const newer = bed.newWorker();
    const olderNotify = counting();
    older.events.subscribe(bed.type, 'notify', olderNotify.handle);
    newer.events.subscribe(bed.type, 'notify', counting().handle);
    newer.events.subscribe(bed.type, 'post-ledger', counting().handle);
    await bed.publish(bed.a, {}, newer.events);
    const event = await bed.onlyEvent();
    // What a dispatcher leaves when it dies after delivering to every handler and before marking the event.
    await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .insertInto('platform.event_delivery')
        .values(
          ['notify', 'post-ledger'].map((handler_name) => ({
            institution_id: bed.a.id,
            event_id: event.id,
            handler_name,
            delivered_at: bed.clock.now(),
          })),
        )
        .execute(),
    );
    expect(await older.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 0 });
    expect(olderNotify.calls()).toBe(0);
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
    // Nothing to report about it: no handler of it is left undelivered. (Events of earlier tests may be reported.)
    expect(bed.logger.textAt('warn')).not.toContain(event.id);
  });
});
