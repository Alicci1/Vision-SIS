import { systemActor } from '../actor';
import type { RequestContext } from '../db/types';
import type { InstitutionId } from '../ids';

// Lowercase words joined by hyphens, starting with a letter, at most 63 characters. The database checks the same format
// on event_delivery.handler_name, outbox_event.handlers and job.name (0015).
const WORK_NAME_PATTERN = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * Names no handler or job may take: the platform's own background work, recorded as system:<name> (or the audit log
 * would record a handler's changes as the runner's), and null, which an array's text form quotes, so the outbox's check
 * on its recorded handlers would refuse it.
 */
export const RESERVED_WORK_NAMES: readonly string[] = [
  'event-dispatcher',
  'job-runner',
  'sign-in-throttle-cleanup',
  'null',
];

/** What a name is taken by. */
export type WorkKind = 'handler' | 'job';

/** True when name is a valid event handler or job name. */
export function isWorkName(name: string): boolean {
  return WORK_NAME_PATTERN.test(name);
}

/**
 * The names of the app's event handlers and jobs, in one registry: each name is one piece of code, so the audit actor
 * system:<name> always says which. The app has one, shared by Events and Jobs.
 */
export class WorkNames {
  readonly #taken = new Map<string, WorkKind>();

  /**
   * Takes the name for one handler or one job. Throws for a name outside the format, a reserved name, or one taken
   * already, by a handler or a job.
   */
  reserve(kind: WorkKind, name: string): void {
    if (!isWorkName(name)) {
      throw new Error(`Invalid ${kind} name`);
    }
    if (RESERVED_WORK_NAMES.includes(name)) {
      throw new Error(`The name ${name} is reserved`);
    }
    const takenBy = this.#taken.get(name);
    if (takenBy !== undefined) {
      throw new Error(`The name ${name} is already used by a ${takenBy}`);
    }
    this.#taken.set(name, kind);
  }
}

/**
 * The context an event handler or a job runs under: the institution whose event or job it is, no account, and the actor
 * system:<name>, so the audit log records every change it makes under its own name. A new object every time: it is
 * made ambient for one run only. Throws for a name outside the format.
 */
export function workContext(institutionId: InstitutionId, name: string): RequestContext {
  if (!isWorkName(name)) {
    throw new Error('Invalid work name');
  }
  return { institutionId, accountId: null, actor: systemActor(name) };
}
