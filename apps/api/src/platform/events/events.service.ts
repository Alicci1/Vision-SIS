import { parseJsonObject, type JsonObject } from '../background/json-object';
import { WorkNames } from '../background/work-name';
import type { Clock } from '../clock/clock';
import type { RequestContext, Tx } from '../db/types';
import type { OutboxEventId } from '../ids';

// Dotted lowercase words, for example enrollment.created. The database checks the same format (0015).
const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const MAX_EVENT_TYPE_LENGTH = 100;

/** An event to publish: its type, and a payload of ids. */
export interface NewEvent {
  readonly type: string;
  /** A JSON object of ids, never personal data: the outbox and the audit log keep it. */
  readonly payload: object;
}

/** An event as a handler receives it. */
export interface DeliveredEvent {
  readonly id: OutboxEventId;
  readonly type: string;
  /** The handler's own copy: changing it changes nothing for other handlers. */
  readonly payload: JsonObject;
  readonly occurredAt: Date;
}

/**
 * Handles one event inside its institution, under ctx (no account, actor system:<handler name>). A TenantDb.run with
 * this very ctx joins the delivery's transaction, so the handler's changes commit together with its delivery record,
 * or not at all when it throws.
 */
export type EventHandler = (ctx: RequestContext, event: DeliveredEvent) => Promise<void>;

/** A handler subscribed to an event type, under its name. */
export interface EventSubscriber {
  readonly handlerName: string;
  readonly handle: EventHandler;
}

/** True when type is a valid event type. */
export function isEventType(type: string): boolean {
  return type.length <= MAX_EVENT_TYPE_LENGTH && EVENT_TYPE_PATTERN.test(type);
}

/**
 * Transactional events: publish writes an event into the outbox in the caller's transaction, so the event exists if
 * and only if the change it reports is saved. The dispatcher delivers it to each of its handlers once.
 *
 * - The handlers are fixed when the event is published: those subscribed to its type in the publishing process. A
 *   handler subscribed later does not receive earlier events, and an event published with no subscribers is dispatched
 *   at once. Every process loads the same modules, so every process subscribes the same handlers at start-up; a worker
 *   that lacks one of an event's handlers (an older release, during a roll-out) delivers the others and leaves the
 *   event for a worker that has it.
 * - A handler removed or renamed in a later release leaves its earlier events undispatched: they stay visible in the
 *   outbox and are not retried.
 * - There is no delivery order, not between events and not between the handlers of one event: a handler must not rely
 *   on another event, or another handler, having been handled first.
 */
export class Events {
  readonly #subscribers = new Map<string, readonly EventSubscriber[]>();

  /** names is the app's one registry of handler and job names; a new one when absent. */
  constructor(
    private readonly clock: Clock,
    private readonly names: WorkNames = new WorkNames(),
  ) {}

  /**
   * Writes the event into the outbox, in trx: the transaction of the change it reports, opened by TenantDb.run, whose
   * institution the event belongs to. A rollback leaves no event. The handlers subscribed to its type now are recorded
   * with it. The payload carries ids, not personal data: it is kept in the outbox and in the audit log, and handlers
   * read what they need through the ids. Throws for a type outside the format or a payload that is not a JSON object.
   */
  async publish(trx: Tx, event: NewEvent): Promise<void> {
    if (!isEventType(event.type)) {
      throw new Error('Invalid event type');
    }
    const payload = parseJsonObject(event.payload);
    if (payload === null) {
      throw new Error('Invalid event payload: expected a JSON object');
    }
    const now = this.clock.now();
    // institution_id is left to the database: it is the institution the transaction is set to.
    await trx
      .insertInto('platform.outbox_event')
      .values({
        type: event.type,
        payload: JSON.stringify(payload),
        handlers: this.subscribersOf(event.type).map((subscriber) => subscriber.handlerName),
        occurred_at: now,
        next_attempt_at: now,
      })
      .execute();
  }

  /**
   * Subscribes a handler to every event of the type published from now on, under handlerName: lowercase words joined by
   * hyphens, at most 63 characters, used by no other handler or job and not reserved. The audit log records the
   * handler's changes as system:<handlerName>.
   *
   * A handler writes only through the ctx it is given: a TenantDb.run with any other context, even a copy of it or a
   * service's own context for the same school, is a transaction of its own, not part of the delivery: it commits even
   * when the delivery fails, and a write of it to a row the delivery holds waits until the delivery ends (a known gap).
   * A handler that runs past two minutes fails, its transaction rolled back, and is tried again.
   *
   * Throws for a type or a name outside the format, a reserved name, and a name already used.
   */
  subscribe(type: string, handlerName: string, fn: EventHandler): void {
    if (!isEventType(type)) {
      throw new Error('Invalid event type');
    }
    this.names.reserve('handler', handlerName);
    this.#subscribers.set(type, [...this.subscribersOf(type), { handlerName, handle: fn }]);
  }

  /** Every subscription in this process, as type and handler name. For the dispatcher. */
  subscriptions(): { readonly type: string; readonly handlerName: string }[] {
    return [...this.#subscribers].flatMap(([type, subscribers]) =>
      subscribers.map((subscriber) => ({ type, handlerName: subscriber.handlerName })),
    );
  }

  /** The handlers subscribed to the type in this process, in the order they subscribed. For the dispatcher. */
  subscribersOf(type: string): readonly EventSubscriber[] {
    return this.#subscribers.get(type) ?? [];
  }
}
