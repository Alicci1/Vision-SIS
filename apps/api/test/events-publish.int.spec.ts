// Publishing events. publish writes the event into the outbox in the caller's transaction, so an event exists if and
// only if the change that published it was saved, and records the handlers subscribed to its type in the publishing
// process: those, and only those, receive it. Handler and job names share one registry, and the runners' own names are
// reserved. Delivery: events-delivery.int.spec.ts; failures: events-failures.int.spec.ts; two dispatchers:
// events-concurrency.int.spec.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkNames } from '../src/platform/background/work-name';
import { Events } from '../src/platform/events/events.service';
import { Jobs } from '../src/platform/jobs/jobs.service';
import { PlannedFailure } from './helpers/background';
import { query } from './helpers/db';
import { EventsTestBed } from './helpers/events';
import { ctxFor } from './helpers/tenancy';

// Fits both a handler and a job.
const noop = async (): Promise<void> => {
  await Promise.resolve();
};

describe('publishing events', () => {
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

  it('publishes only if the change commits', async () => {
    await expect(
      bed.fx.tenantDb.run(ctxFor(bed.a), async (trx) => {
        await bed.events.publish(trx, { type: bed.type, payload: { campusId: 'rolled back' } });
        throw new PlannedFailure();
      }),
    ).rejects.toThrow(PlannedFailure);
    expect(await bed.outbox(bed.a)).toEqual([]);

    await bed.publish(bed.a, { campusId: 'committed' });
    // toMatchObject on an array also checks its length: one row, with every column but its id as given here.
    expect(await bed.outbox(bed.a)).toMatchObject([
      {
        institution_id: bed.a.id,
        payload: { campusId: 'committed' },
        handlers: [],
        occurred_at: bed.clock.now(),
        dispatched_at: null,
        attempts: 0,
        next_attempt_at: bed.clock.now(),
        last_error_code: null,
      },
    ]);
  });

  it('records the handlers subscribed to the type in the publishing process, in the order they subscribed', async () => {
    bed.events.subscribe(bed.type, 'second-added-first', noop);
    bed.events.subscribe(bed.type, 'first-added-second', noop);
    bed.events.subscribe(`${bed.type}.other`, 'another-type', noop);
    await bed.publish(bed.a);
    expect((await bed.onlyEvent()).handlers).toEqual(['second-added-first', 'first-added-second']);
  });

  it('refuses handler names outside the format, reserved names and a name already used', () => {
    for (const name of [
      '',
      'Upper',
      '1-starts-with-digit',
      'under_score',
      'dot.ted',
      'a'.repeat(64),
    ]) {
      expect(() => {
        bed.events.subscribe(bed.type, name, noop);
      }).toThrow('Invalid handler name');
    }
    for (const name of ['event-dispatcher', 'job-runner', 'sign-in-throttle-cleanup']) {
      expect(() => {
        bed.events.subscribe(bed.type, name, noop);
      }).toThrow('is reserved');
    }
    bed.events.subscribe(bed.type, 'once', noop);
    expect(() => {
      bed.events.subscribe(bed.type, 'once', noop);
    }).toThrow('already used');
    // One name, one handler: the audit log records it as system:once, so another type may not take it too.
    expect(() => {
      bed.events.subscribe(`${bed.type}.other`, 'once', noop);
    }).toThrow('already used');
  });

  it('keeps one registry of names for handlers and jobs', () => {
    const names = new WorkNames();
    const events = new Events(bed.clock, names);
    const jobs = new Jobs(bed.fx.tenantDb, bed.clock, names);
    events.subscribe(bed.type, 'shared-name', noop);
    expect(() => {
      jobs.register('shared-name', noop);
    }).toThrow('already used');
    jobs.register('job-name', noop);
    expect(() => {
      events.subscribe(bed.type, 'job-name', noop);
    }).toThrow('already used');
  });

  it('refuses event types outside the format', () => {
    for (const badType of [
      '',
      'Upper.case',
      'ends.',
      '.starts',
      'two..dots',
      `a${'b'.repeat(100)}`,
    ]) {
      expect(() => {
        bed.events.subscribe(badType, 'fine', noop);
      }).toThrow('Invalid event type');
    }
  });

  it('refuses a publish with a type outside the format or a payload that is not a JSON object', async () => {
    const publishing = (type: string, payload: object): Promise<void> =>
      bed.fx.tenantDb.run(ctxFor(bed.a), (trx) => bed.events.publish(trx, { type, payload }));
    await expect(publishing('Bad Type', {})).rejects.toThrow('Invalid event type');
    await expect(publishing(bed.type, { when: new Date() })).rejects.toThrow(
      'Invalid event payload',
    );
    await expect(publishing(bed.type, [1, 2])).rejects.toThrow('Invalid event payload');
    expect(await bed.outbox(bed.a)).toEqual([]);
  });

  it('checks the formats in the database too', async () => {
    await bed.publish(bed.a);
    const event = await bed.onlyEvent();
    const insertDelivery = bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .insertInto('platform.event_delivery')
        .values({
          institution_id: bed.a.id,
          event_id: event.id,
          handler_name: 'Not_Valid',
          delivered_at: bed.clock.now(),
        })
        .execute(),
    );
    await expect(insertDelivery).rejects.toThrow(/event_delivery_handler_name_format/);
    const insertEvent = (type: string, handlers: string[]): Promise<unknown> =>
      bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
        trx
          .insertInto('platform.outbox_event')
          .values({
            type,
            payload: '{}',
            handlers,
            occurred_at: bed.clock.now(),
            next_attempt_at: bed.clock.now(),
          })
          .execute(),
      );
    await expect(insertEvent('Not Valid', [])).rejects.toThrow(/outbox_event_type_format/);
    for (const handlers of [['Not_Valid'], ['fine', ''], ['a,b']]) {
      await expect(insertEvent(bed.type, handlers)).rejects.toThrow(/outbox_event_handlers_format/);
    }
  });

  it('records a delivery only for an event of the same institution', async () => {
    await bed.publish(bed.a);
    const event = await bed.onlyEvent();
    await expect(
      bed.fx.tenantDb.run(ctxFor(bed.b), (trx) =>
        trx
          .insertInto('platform.event_delivery')
          .values({
            institution_id: bed.b.id,
            event_id: event.id,
            handler_name: 'cross',
            delivered_at: bed.clock.now(),
          })
          .execute(),
      ),
    ).rejects.toThrow(/event_delivery_of_event/);
  });

  it('gives the app role only the grants the outbox needs', async () => {
    const { rows } = await query(
      bed.fx.testDb.adminUrl,
      `select table_name::text as "table", privilege_type::text as privilege
       from information_schema.role_table_grants
       where grantee = 'visionsis_app' and table_name in ('outbox_event', 'event_delivery')
       order by 1, 2`,
    );
    expect(rows).toEqual([
      { table: 'event_delivery', privilege: 'SELECT' },
      { table: 'outbox_event', privilege: 'SELECT' },
    ]);
    const columns = await query(
      bed.fx.testDb.adminUrl,
      `select table_name::text as "table", column_name::text as "column", privilege_type::text as privilege
       from information_schema.column_privileges
       where grantee = 'visionsis_app' and table_name in ('outbox_event', 'event_delivery')
         and privilege_type in ('INSERT', 'UPDATE')
       order by 1, 3, 2`,
    );
    expect(columns.rows).toEqual([
      { table: 'event_delivery', column: 'delivered_at', privilege: 'INSERT' },
      { table: 'event_delivery', column: 'event_id', privilege: 'INSERT' },
      { table: 'event_delivery', column: 'handler_name', privilege: 'INSERT' },
      { table: 'event_delivery', column: 'institution_id', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'handlers', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'next_attempt_at', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'occurred_at', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'payload', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'type', privilege: 'INSERT' },
      { table: 'outbox_event', column: 'attempts', privilege: 'UPDATE' },
      { table: 'outbox_event', column: 'dispatched_at', privilege: 'UPDATE' },
      { table: 'outbox_event', column: 'last_error_code', privilege: 'UPDATE' },
      { table: 'outbox_event', column: 'next_attempt_at', privilege: 'UPDATE' },
    ]);
  });
});
