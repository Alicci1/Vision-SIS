import { z } from 'zod';

// A PostgreSQL bigint, which the driver gives as a decimal string. It is only compared and copied here, never
// computed: the database adds one.
const sessionEpochSchema = z.string().regex(/^\d+$/).brand<'SessionEpoch'>();

/**
 * An account's session counter: as the account holds it now, or as a session recorded it when its sign-in read the
 * account. Only parseSessionEpoch produces one.
 */
export type SessionEpoch = z.infer<typeof sessionEpochSchema>;

/** Checks that value is a session counter as the database gives it, and brands it. Throws otherwise. */
export function parseSessionEpoch(value: unknown): SessionEpoch {
  const result = sessionEpochSchema.safeParse(value);
  if (!result.success) {
    throw new Error('Invalid session epoch: expected a whole number');
  }
  return result.data;
}
