import type { LoggerService } from '@nestjs/common';
import { parseJsonObject } from '../background/json-object';
import { failureCodeOf } from '../background/retry';
import { withinTimeLimit } from '../background/time-limit';
import { workContext } from '../background/work-name';
import type { Clock } from '../clock/clock';
import { isLockNotAvailable } from '../db/lock-not-available';
import type { TenantDb } from '../db/tenant-db';
import { isUniqueViolation } from '../db/unique-violation';
import type { InstitutionId, OutboxEventId } from '../ids';
import type { DeliveryOutcome } from './dispatch-summary';
import type { DueEvent } from './due-events';
import type { DeliveredEvent, EventSubscriber } from './events.service';

/** The unique key that lets a handler run once per event (0015). */
const DELIVERY_ONCE = 'event_delivery_once';

/** An event being delivered: its id, parsed, and its row. */
export interface EventInHand {
  readonly id: OutboxEventId;
  readonly row: DueEvent;
}

/** What one delivery needs. */
export interface DeliveryOptions {
  readonly tenantDb: TenantDb;
  readonly clock: Clock;
  readonly logger: LoggerService;
  /** How long a handler may run. */
  readonly runTimeLimitMs: number;
  /** How long the delivery row's insert waits for another dispatcher's delivery of the same event. */
  readonly lockTimeoutMs: number;
}

/** Another dispatcher held the event's delivery row past the lock limit. */
class DeliveryBusy extends Error {}

/**
 * Delivers one event to one handler, for the dispatcher: the delivery row and the handler's changes in one transaction,
 * the ambient one of the handler's context. Never logs a payload or an error message: only ids, types, names and codes.
 */
export class Delivery {
  constructor(private readonly options: DeliveryOptions) {}

  /**
   * In one transaction, the ambient one of the handler's context: inserts the delivery row first, waiting at most the
   * lock limit for another dispatcher's, then runs the handler within its time limit. A refusal by the delivery row's
   * unique key means another dispatcher delivered it meanwhile.
   */
  async deliver(
    institutionId: InstitutionId,
    event: EventInHand,
    subscriber: EventSubscriber,
  ): Promise<DeliveryOutcome> {
    const handlerCtx = workContext(institutionId, subscriber.handlerName);
    try {
      await this.options.tenantDb.runAsAmbient(handlerCtx, async (trx) => {
        try {
          await this.options.tenantDb.withLockTimeout(trx, this.options.lockTimeoutMs, () =>
            trx
              .insertInto('platform.event_delivery')
              .values({
                institution_id: institutionId,
                event_id: event.id,
                handler_name: subscriber.handlerName,
                delivered_at: this.options.clock.now(),
              })
              .execute(),
          );
        } catch (error: unknown) {
          if (isLockNotAvailable(error)) {
            throw new DeliveryBusy();
          }
          throw error;
        }
        await withinTimeLimit(
          subscriber.handle(handlerCtx, this.deliveredEvent(event)),
          this.options.runTimeLimitMs,
        );
      });
      return { kind: 'delivered' };
    } catch (error: unknown) {
      if (error instanceof DeliveryBusy) {
        return { kind: 'busy' };
      }
      if (isUniqueViolation(error, DELIVERY_ONCE)) {
        return { kind: 'already-delivered' };
      }
      const code = failureCodeOf(error);
      this.options.logger.warn(
        `Event ${event.id} (${event.row.type}) failed in handler ${subscriber.handlerName}: ${code}`,
      );
      return { kind: 'failed', code };
    }
  }

  /** The event as one handler receives it, with a payload of its own. */
  private deliveredEvent(event: EventInHand): DeliveredEvent {
    const payload = parseJsonObject(structuredClone(event.row.payload));
    if (payload === null) {
      // The database refuses a payload that is not an object, so this is never reached.
      throw new Error('An outbox payload is not a JSON object');
    }
    return { id: event.id, type: event.row.type, payload, occurredAt: event.row.occurred_at };
  }
}
