// Delivering events. The dispatcher runs each handler recorded on an event once: in the ambient transaction of the
// handler's context it writes the delivery row, then runs the handler, so the handler's changes and its delivery commit
// together. Which handlers an event has, and a worker that lacks one: events-handlers.int.spec.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditService } from '../src/platform/audit/audit.service';
import { retryDelayMs } from '../src/platform/background/retry';
import type { RequestContext } from '../src/platform/db/types';
import type { DeliveredEvent } from '../src/platform/events/events.service';
import { PlannedFailure } from './helpers/background';
import { EventsTestBed } from './helpers/events';
import { createCampus, ctxFor, renameCampus } from './helpers/tenancy';

// How long a step of a handler waits on something that is not a query before it writes.
const LATE_STEP_MS = 150;
const EARLY_FAILURE_MS = 20;

describe('delivering events', () => {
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

  it('delivers to every subscriber once, inside the event institution, as the handler', async () => {
    const seen: { handler: string; ctx: RequestContext; event: DeliveredEvent }[] = [];
    for (const handler of ['first', 'second']) {
      bed.events.subscribe(bed.type, handler, async (ctx, event) => {
        seen.push({ handler, ctx, event });
        await Promise.resolve();
      });
    }
    await bed.publish(bed.a, { campusId: 'a1' });
    await bed.publish(bed.b, { campusId: 'b1' });

    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 4, failed: 0 });
    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 0 });

    const calls = seen.map((call) => ({
      handler: call.handler,
      ctx: call.ctx,
      payload: call.event.payload,
    }));
    const expected = ['first', 'second'].flatMap((handler) =>
      [
        { school: bed.a, payload: { campusId: 'a1' } },
        { school: bed.b, payload: { campusId: 'b1' } },
      ].map(({ school, payload }) => ({
        handler,
        ctx: { institutionId: school.id, accountId: null, actor: `system:${handler}` },
        payload,
      })),
    );
    expect(calls).toHaveLength(expected.length);
    expect(calls).toEqual(expect.arrayContaining(expected));
    const event = await bed.onlyEvent(bed.a);
    expect(seen.find((call) => call.ctx.institutionId === bed.a.id)?.event).toEqual({
      id: event.id,
      type: bed.type,
      payload: { campusId: 'a1' },
      occurredAt: bed.clock.now(),
    });
    expect(await bed.deliveredTo()).toEqual(['first', 'second']);
    expect(event.dispatched_at).toEqual(bed.clock.now());
    expect((await bed.onlyEvent(bed.b)).dispatched_at).toEqual(bed.clock.now());
  });

  it('commits a handler change with its delivery, audited under the handler', async () => {
    const audit = new AuditService(bed.fx.tenantDb);
    const campusId = await createCampus(bed.fx.tenantDb, ctxFor(bed.a), 'Before');
    bed.events.subscribe(bed.type, 'rename-campus', (ctx) =>
      renameCampus(bed.fx.tenantDb, ctx, campusId, 'After'),
    );
    await bed.publish(bed.a, { campusId });
    await bed.dispatcher.tick();
    const history = await audit.history(ctxFor(bed.a), 'platform.campus', campusId);
    expect(history.at(-1)).toMatchObject({ action: 'update', actor: 'system:rename-campus' });
    expect(history.at(-1)?.new_row?.['name']).toBe('After');
    const [delivery] = await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .selectFrom('platform.event_delivery')
        .select('id')
        .where('handler_name', '=', 'rename-campus')
        .execute(),
    );
    expect(delivery).toBeDefined();
    const deliveryHistory = await audit.history(
      ctxFor(bed.a),
      'platform.event_delivery',
      delivery?.id ?? '',
    );
    expect(deliveryHistory.map((entry) => entry.actor)).toEqual(['system:rename-campus']);
  });

  it('rolls back a failed handler change with its delivery record', async () => {
    const campusId = await createCampus(bed.fx.tenantDb, ctxFor(bed.a), 'Unchanged');
    bed.events.subscribe(bed.type, 'rename-then-fail', async (ctx) => {
      await renameCampus(bed.fx.tenantDb, ctx, campusId, 'Changed');
      throw new PlannedFailure();
    });
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 1 });
    const campus = await bed.fx.tenantDb.run(ctxFor(bed.a), (trx) =>
      trx
        .selectFrom('platform.campus')
        .select('name')
        .where('id', '=', campusId)
        .executeTakeFirstOrThrow(),
    );
    expect(campus.name).toBe('Unchanged');
    expect(await bed.deliveredTo()).toEqual([]);
  });

  it('gives each handler its own copy of the payload', async () => {
    const seen: unknown[] = [];
    bed.events.subscribe(bed.type, 'changes-its-copy', async (_ctx, event) => {
      event.payload['campusId'] = 'changed by the first handler';
      await Promise.resolve();
    });
    bed.events.subscribe(bed.type, 'reads-its-copy', async (_ctx, event) => {
      seen.push(event.payload['campusId']);
      await Promise.resolve();
    });
    await bed.publish(bed.a, { campusId: 'as published' });
    await bed.dispatcher.tick();
    expect(seen).toEqual(['as published']);
  });

  it('dispatches at once an event published with no subscribers', async () => {
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 0, failed: 0 });
    expect((await bed.onlyEvent()).dispatched_at).toEqual(bed.clock.now());
  });

  it('keeps no change from a step of a failed handler that was still running when it failed', async () => {
    const effect = `ledger entry ${String(Date.now())}`;
    let calls = 0;
    const lateSteps: Promise<unknown>[] = [];
    bed.events.subscribe(bed.type, 'post-charge', async (ctx) => {
      calls += 1;
      const first = calls === 1;
      // Two steps run together, as Promise.all runs them. The check fails on the first delivery only, while the
      // posting step still waits on something that is not a query.
      const post = (async (): Promise<void> => {
        await sleep(LATE_STEP_MS);
        await createCampus(bed.fx.tenantDb, ctx, effect);
      })();
      lateSteps.push(post.catch(() => undefined));
      const check = (async (): Promise<void> => {
        await sleep(EARLY_FAILURE_MS);
        if (first) {
          throw new PlannedFailure();
        }
      })();
      await Promise.all([post, check]);
    });
    await bed.publish(bed.a);
    expect(await bed.dispatcher.tick()).toMatchObject({ failed: 1 });
    await Promise.all(lateSteps);
    expect(await bed.campusesNamed(effect)).toBe(0);
    bed.clock.advance(retryDelayMs(1));
    expect(await bed.dispatcher.tick()).toMatchObject({ delivered: 1 });
    await Promise.all(lateSteps);
    expect(await bed.campusesNamed(effect)).toBe(1);
    expect(calls).toBe(2);
  });
});
