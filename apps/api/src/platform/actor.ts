import type { AccountId } from './ids';

// A job name: lowercase letters, digits, dots, underscores and hyphens, starting with a letter or digit.
const SYSTEM_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * The actor recorded for work done on a request before anyone has signed in. Application code names actors only
 * through this constant and the functions below; the audit trigger refuses anything but visible ASCII.
 */
export const ANONYMOUS_ACTOR = 'anonymous';

/** The actor for work a signed-in account does at an institution it belongs to. */
export function accountActor(accountId: AccountId): string {
  return `account:${accountId}`;
}

/** The actor for work an operator does at an institution under a support grant. */
export function operatorActor(accountId: AccountId): string {
  return `operator:${accountId}`;
}

/** The actor for work a background job does, for example system:crypto. Throws for a name outside the format. */
export function systemActor(name: string): string {
  if (!SYSTEM_NAME_PATTERN.test(name)) {
    throw new Error('Invalid system actor name');
  }
  return `system:${name}`;
}
