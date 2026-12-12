import { DatabaseError } from 'pg';

// SQLSTATE lock_not_available: a lock wait passed lock_timeout.
const LOCK_NOT_AVAILABLE = '55P03';

/** True when the error is the database giving up on a lock wait that passed the transaction's lock_timeout. */
export function isLockNotAvailable(error: unknown): boolean {
  return error instanceof DatabaseError && error.code === LOCK_NOT_AVAILABLE;
}
