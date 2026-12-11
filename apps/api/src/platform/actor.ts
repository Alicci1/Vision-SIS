import { z } from 'zod';
import type { AccountId } from './ids';

// A job name: lowercase letters, digits, dots, underscores and hyphens, starting with a letter or digit.
const SYSTEM_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
// What the audit triggers accept: the printable ASCII characters other than the space.
const actorSchema = z
  .string()
  .regex(/^[!-~]+$/)
  .brand<'Actor'>();

/**
 * Who a change is recorded under in the audit logs. Only the constant and the functions below make one, so code
 * that writes a global table through SystemDb names its actor in one of these forms.
 */
export type Actor = z.infer<typeof actorSchema>;

/**
 * The actor recorded for work done on a request before anyone has signed in. Application code names actors only
 * through this constant and the functions below; the audit trigger refuses anything but visible ASCII.
 */
export const ANONYMOUS_ACTOR: Actor = actorSchema.parse('anonymous');

/** The actor for work a signed-in account does at an institution it belongs to. */
export function accountActor(accountId: AccountId): Actor {
  return actorSchema.parse(`account:${accountId}`);
}

/** The actor for work an operator does at an institution under a support grant. */
export function operatorActor(accountId: AccountId): Actor {
  return actorSchema.parse(`operator:${accountId}`);
}

/** The actor for work a background job does, for example system:crypto. Throws for a name outside the format. */
export function systemActor(name: string): Actor {
  if (!SYSTEM_NAME_PATTERN.test(name)) {
    throw new Error('Invalid system actor name');
  }
  return actorSchema.parse(`system:${name}`);
}
