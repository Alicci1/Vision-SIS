import { DatabaseError } from 'pg';

// SQLSTATE unique_violation.
const UNIQUE_VIOLATION = '23505';

/**
 * True when the error is the database refusing a row because it would break the named unique constraint or index. Lets
 * a write that races another be answered as a conflict rather than an internal error.
 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof DatabaseError &&
    error.code === UNIQUE_VIOLATION &&
    error.constraint === constraint
  );
}
