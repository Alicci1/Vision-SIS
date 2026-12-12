import { Logger, type LoggerService } from '@nestjs/common';
import { allInstitutionIds } from '../background/institution-ids';
import { retryDelayMs } from '../background/retry';
import { RUN_TIME_LIMIT_MS } from '../background/time-limit';
import { workContext } from '../background/work-name';
import type { Clock } from '../clock/clock';
import type { SystemDb } from '../db/system-db';
import type { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { parseOutboxEventId, type InstitutionId, type OutboxEventId } from '../ids';
import { Delivery, type EventInHand } from './delivery';
import {
  MAX_EVENT_ATTEMPTS,
  readDueEvents,
  readUnfinishableEvents,
  type DueEvent,
  type DueQuery,
} from './due-events';
import { NOTHING_DISPATCHED, sumOf, summaryOf, type DispatchSummary } from './dispatch-summary';
import type { Events } from './events.service';

export type { DispatchSummary } from './dispatch-summary';
export { MAX_EVENT_ATTEMPTS } from './due-events';
/** The most events of one institution a tick takes on, by default; the rest wait for the next tick. */
const EVENTS_PER_TICK = 100;
/** How long a delivery waits, by default, for another dispatcher's delivery of the same event before skipping it. */
const DELIVERY_LOCK_LIMIT_MS = 5_000;
/** The dispatcher's own bookkeeping is recorded as system:event-dispatcher. */
const DISPATCHER_NAME = 'event-dispatcher';

/** What the dispatcher, the worker, and tests need to build one. */
export interface DispatcherOptions {
  readonly tenantDb: TenantDb;
  readonly systemDb: SystemDb;
  readonly events: Events;
  readonly clock: Clock;
  /** Where failures are reported. A Nest logger named after the class when absent. */
  readonly logger?: LoggerService;
  /** How long a handler may run. RUN_TIME_LIMIT_MS (two minutes) when absent. */
  readonly runTimeLimitMs?: number;
  /** How long a delivery waits for another dispatcher's delivery of the same event. Five seconds when absent. */
  readonly lockTimeoutMs?: number;
  /** The most events of one institution a tick takes on. 100 when absent. */
  readonly eventsPerTick?: number;
}

/**
 * Delivers the outbox's events to the handlers recorded on each, one handler at a time. For each handler without a
 * delivery row yet, in the ambient transaction of the handler's context, it first inserts the delivery row, then runs
 * the handler: both commit, or neither does. A second dispatcher delivering the same event at the same time waits on
 * the delivery row's unique key, is refused once the first commits, and rolls back with no effect; it waits no longer
 * than the lock limit, then skips the event for this tick. A handler that fails or passes its time limit is retried
 * after a backoff, up to MAX_EVENT_ATTEMPTS attempts of the event; the handlers that succeeded are never run again. An
 * event is dispatched once every recorded handler has a delivery row: a handler this process lacks leaves it for
 * another worker. Never logs a payload or an error message: only ids, types, names and error codes.
 */
export class Dispatcher {
  readonly #tenantDb: TenantDb;
  readonly #systemDb: SystemDb;
  readonly #events: Events;
  readonly #clock: Clock;
  readonly #logger: LoggerService;
  readonly #delivery: Delivery;
  readonly #eventsPerTick: number;
  /** Events already reported as waiting for a handler this process lacks, so each is reported once. */
  readonly #reportedMissing = new Set<string>();

  constructor(options: DispatcherOptions) {
    this.#tenantDb = options.tenantDb;
    this.#systemDb = options.systemDb;
    this.#events = options.events;
    this.#clock = options.clock;
    this.#logger = options.logger ?? new Logger(Dispatcher.name);
    this.#delivery = new Delivery({
      tenantDb: options.tenantDb,
      clock: options.clock,
      logger: this.#logger,
      runTimeLimitMs: options.runTimeLimitMs ?? RUN_TIME_LIMIT_MS,
      lockTimeoutMs: options.lockTimeoutMs ?? DELIVERY_LOCK_LIMIT_MS,
    });
    this.#eventsPerTick = options.eventsPerTick ?? EVENTS_PER_TICK;
  }

  /**
   * Delivers every due event of every institution: not yet dispatched, fewer than MAX_EVENT_ATTEMPTS failed attempts,
   * and its next attempt due by the clock. An event this process can make no progress on (every handler of it this
   * process holds has delivered, and one it lacks has not) is not read, so it never takes a newer event's place; it is
   * reported once. Once the signal aborts, stops after the handler in hand.
   */
  async tick(signal?: AbortSignal): Promise<DispatchSummary> {
    let summary = NOTHING_DISPATCHED;
    for (const institutionId of await allInstitutionIds(this.#systemDb)) {
      if (signal?.aborted === true) {
        break;
      }
      summary = sumOf(summary, await this.dispatchInstitution(institutionId, signal));
    }
    return summary;
  }

  private async dispatchInstitution(
    institutionId: InstitutionId,
    signal: AbortSignal | undefined,
  ): Promise<DispatchSummary> {
    const ctx = workContext(institutionId, DISPATCHER_NAME);
    const query: DueQuery = {
      now: this.#clock.now(),
      limit: this.#eventsPerTick,
      held: this.#events.subscriptions(),
    };
    const due = await this.#tenantDb.run(ctx, (trx) => readDueEvents(trx, query));
    let summary = NOTHING_DISPATCHED;
    for (const row of due) {
      if (signal?.aborted === true) {
        return summary;
      }
      summary = sumOf(summary, await this.dispatchEvent(ctx, row, signal));
    }
    await this.reportUnfinishable(ctx, query);
    return summary;
  }

  /** Reports, once each, the due events this process can make no progress on: it lacks a handler they wait for. */
  private async reportUnfinishable(ctx: RequestContext, query: DueQuery): Promise<void> {
    const unfinishable = await this.#tenantDb.run(ctx, (trx) =>
      readUnfinishableEvents(trx, { ...query, reported: [...this.#reportedMissing] }),
    );
    for (const event of unfinishable) {
      const held = new Set(
        query.held
          .filter((handler) => handler.type === event.type)
          .map((handler) => handler.handlerName),
      );
      this.reportMissing(
        { id: event.id, type: event.type },
        event.handlers.filter((name) => !held.has(name)),
      );
    }
  }

  /**
   * Runs the event's recorded handlers that have no delivery row yet and that this process has, then records the
   * failure, or marks the event dispatched once every recorded handler has a row. A busy event is left as it is.
   */
  private async dispatchEvent(
    ctx: RequestContext,
    row: DueEvent,
    signal: AbortSignal | undefined,
  ): Promise<DispatchSummary> {
    const event: EventInHand = { id: parseOutboxEventId(row.id), row };
    const delivered = await this.deliveredHandlers(ctx, event.id);
    const subscribers = this.#events.subscribersOf(row.type);
    let summary = NOTHING_DISPATCHED;
    let failureCode: string | null = null;
    let busy = false;
    const missing: string[] = [];
    for (const handlerName of row.handlers) {
      if (signal?.aborted === true) {
        break;
      }
      if (delivered.has(handlerName)) {
        continue;
      }
      const subscriber = subscribers.find((candidate) => candidate.handlerName === handlerName);
      if (subscriber === undefined) {
        missing.push(handlerName);
        continue;
      }
      const outcome = await this.#delivery.deliver(ctx.institutionId, event, subscriber);
      summary = sumOf(summary, summaryOf(outcome));
      if (outcome.kind === 'busy') {
        // Another dispatcher holds the event: leave the rest of it to that one for this tick.
        busy = true;
        break;
      }
      if (outcome.kind === 'failed') {
        failureCode ??= outcome.code;
      }
    }
    this.reportMissing({ id: event.id, type: row.type }, missing);
    if (failureCode !== null) {
      await this.recordFailure(ctx, row, failureCode);
    } else if (!busy) {
      await this.markDispatched(ctx, event.id, row.handlers);
    }
    return summary;
  }

  /** Logs, once per event in this process, the recorded handlers it lacks: the event's id, its type and their names. */
  private reportMissing(
    event: { readonly id: string; readonly type: string },
    missing: readonly string[],
  ): void {
    if (missing.length === 0 || this.#reportedMissing.has(event.id)) {
      return;
    }
    this.#reportedMissing.add(event.id);
    this.#logger.warn(
      `Event ${event.id} (${event.type}) waits for handlers this worker lacks: ${missing.join(', ')}`,
    );
  }

  private async deliveredHandlers(
    ctx: RequestContext,
    eventId: OutboxEventId,
  ): Promise<Set<string>> {
    const rows = await this.#tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.event_delivery')
        .select('handler_name')
        .where('event_id', '=', eventId)
        .execute(),
    );
    return new Set(rows.map((row) => row.handler_name));
  }

  /** Marks the event dispatched once every recorded handler has a delivery row. An event with none is at once. */
  private async markDispatched(
    ctx: RequestContext,
    eventId: OutboxEventId,
    handlers: readonly string[],
  ): Promise<void> {
    await this.#tenantDb.run(ctx, async (trx) => {
      if (handlers.length > 0) {
        const rows = await trx
          .selectFrom('platform.event_delivery')
          .select('handler_name')
          .where('event_id', '=', eventId)
          .where('handler_name', 'in', handlers)
          .execute();
        if (rows.length < new Set(handlers).size) {
          return;
        }
      }
      await trx
        .updateTable('platform.outbox_event')
        .set({ dispatched_at: this.#clock.now() })
        .where('id', '=', eventId)
        .where('dispatched_at', 'is', null)
        .execute();
    });
  }

  /**
   * Counts a failed attempt, in a transaction of its own: the failed handler's changes have rolled back. The next
   * attempt waits for the backoff. Never past MAX_EVENT_ATTEMPTS, even when two dispatchers count the same failure.
   */
  private async recordFailure(ctx: RequestContext, row: DueEvent, code: string): Promise<void> {
    const nextAttemptAt = new Date(this.#clock.now().getTime() + retryDelayMs(row.attempts + 1));
    await this.#tenantDb.run(ctx, (trx) =>
      trx
        .updateTable('platform.outbox_event')
        .set((eb) => ({
          attempts: eb('attempts', '+', 1),
          next_attempt_at: nextAttemptAt,
          last_error_code: code,
        }))
        .where('id', '=', row.id)
        .where('dispatched_at', 'is', null)
        .where('attempts', '<', MAX_EVENT_ATTEMPTS)
        .execute(),
    );
  }
}
