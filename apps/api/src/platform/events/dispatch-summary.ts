/**
 * What one tick did: deliveries made, deliveries another dispatcher had made meanwhile, handlers that failed, and events
 * skipped because another dispatcher was still delivering them.
 */
export interface DispatchSummary {
  readonly delivered: number;
  readonly alreadyDelivered: number;
  readonly failed: number;
  readonly busy: number;
}

/** How one handler's delivery ended. */
export type DeliveryOutcome =
  | { readonly kind: 'delivered' }
  | { readonly kind: 'already-delivered' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'failed'; readonly code: string };

/** A summary of no work. */
export const NOTHING_DISPATCHED: DispatchSummary = {
  delivered: 0,
  alreadyDelivered: 0,
  failed: 0,
  busy: 0,
};

/** Both summaries together. */
export function sumOf(a: DispatchSummary, b: DispatchSummary): DispatchSummary {
  return {
    delivered: a.delivered + b.delivered,
    alreadyDelivered: a.alreadyDelivered + b.alreadyDelivered,
    failed: a.failed + b.failed,
    busy: a.busy + b.busy,
  };
}

/** The summary of one delivery. */
export function summaryOf(outcome: DeliveryOutcome): DispatchSummary {
  switch (outcome.kind) {
    case 'delivered':
      return { ...NOTHING_DISPATCHED, delivered: 1 };
    case 'already-delivered':
      return { ...NOTHING_DISPATCHED, alreadyDelivered: 1 };
    case 'busy':
      return { ...NOTHING_DISPATCHED, busy: 1 };
    case 'failed':
      return { ...NOTHING_DISPATCHED, failed: 1 };
    default: {
      const unknown: never = outcome;
      throw new Error(`Unknown delivery outcome: ${String(unknown)}`);
    }
  }
}
