import { sql, type RawBuilder } from 'kysely';
import type { Json } from '../db/generated/db';
import type { Tx } from '../db/types';

/** Failed attempts after which an event is no longer tried: it stays in the outbox, undelivered, for someone to see. */
export const MAX_EVENT_ATTEMPTS = 10;

/** A handler this process holds: an event type and the name of a handler subscribed to it here. */
export interface HeldHandler {
  readonly type: string;
  readonly handlerName: string;
}

/** An event that is due, as the dispatcher reads it. */
export interface DueEvent {
  readonly id: string;
  readonly type: string;
  readonly payload: Json;
  readonly handlers: string[];
  readonly occurred_at: Date;
  readonly attempts: number;
}

/** An event this process can make no progress on, as far as reporting it needs. */
export interface UnfinishableEvent {
  readonly id: string;
  readonly type: string;
  readonly handlers: string[];
}

/** Which due events to read: due by now, at most limit of them, for a process that holds these handlers. */
export interface DueQuery {
  readonly now: Date;
  readonly limit: number;
  readonly held: readonly HeldHandler[];
}

/**
 * True for an event this process can make progress on: every recorded handler has a delivery row (it is left to mark
 * dispatched, also when a dispatcher died before marking it), or a recorded handler that has none is one this process
 * holds. Any other event waits only for handlers this process lacks: reading it would only take a place in the batch.
 */
function progressPossible(held: readonly HeldHandler[]): RawBuilder<boolean> {
  const types = held.map((handler) => handler.type);
  const names = held.map((handler) => handler.handlerName);
  return sql<boolean>`(
    not exists (
      select from unnest(outbox_event.handlers) as recorded (name)
      where not exists (
        select from platform.event_delivery delivery
        where delivery.event_id = outbox_event.id and delivery.handler_name = recorded.name
      )
    )
    or exists (
      select from unnest(outbox_event.handlers) as recorded (name)
      join unnest(${types}::text[], ${names}::text[]) as held (type, name)
        on held.type = outbox_event.type and held.name = recorded.name
      where not exists (
        select from platform.event_delivery delivery
        where delivery.event_id = outbox_event.id and delivery.handler_name = recorded.name
      )
    )
  )`;
}

/**
 * The institution's due events this process can make progress on, oldest attempt first: not dispatched, fewer than
 * MAX_EVENT_ATTEMPTS failed attempts, next attempt due by now. Run inside the institution's transaction.
 */
export async function readDueEvents(trx: Tx, query: DueQuery): Promise<DueEvent[]> {
  return trx
    .selectFrom('platform.outbox_event')
    .select(['id', 'type', 'payload', 'handlers', 'occurred_at', 'attempts'])
    .where('dispatched_at', 'is', null)
    .where('attempts', '<', MAX_EVENT_ATTEMPTS)
    .where('next_attempt_at', '<=', query.now)
    .where(progressPossible(query.held))
    .orderBy('next_attempt_at')
    .orderBy('id')
    .limit(query.limit)
    .execute();
}

/**
 * The institution's due events this process can make no progress on and has not reported yet, for reporting once each.
 * Run inside the institution's transaction.
 */
export async function readUnfinishableEvents(
  trx: Tx,
  query: DueQuery & { readonly reported: readonly string[] },
): Promise<UnfinishableEvent[]> {
  return trx
    .selectFrom('platform.outbox_event')
    .select(['id', 'type', 'handlers'])
    .where('dispatched_at', 'is', null)
    .where('attempts', '<', MAX_EVENT_ATTEMPTS)
    .where('next_attempt_at', '<=', query.now)
    .where(sql<boolean>`not ${progressPossible(query.held)}`)
    .where(sql<boolean>`outbox_event.id <> all(${query.reported}::uuid[])`)
    .orderBy('next_attempt_at')
    .orderBy('id')
    .limit(query.limit)
    .execute();
}
