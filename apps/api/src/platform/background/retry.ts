import { DatabaseError } from 'pg';

/** An error of our own that names its failure with a lowercase snake-case code, which failure records may keep. */
export abstract class CodedError extends Error {
  abstract readonly code: string;
}

const SECOND_MS = 1_000;
/** The wait after the first failed attempt. It doubles with each failed attempt after that. */
export const FIRST_RETRY_DELAY_MS = 30 * SECOND_MS;
/** The longest wait between two attempts. */
export const MAX_RETRY_DELAY_MS = 60 * 60 * SECOND_MS;
// Far past the point where the delay reaches its cap, and small enough that the power stays exact.
const MAX_DOUBLINGS = 30;

/**
 * What a failure record may hold: the pattern the database checks last_error_code against, on outbox_event and on job
 * (0015). failureCodeOf never gives anything else, so recording a failure cannot be refused.
 */
export const FAILURE_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

// The only shapes of code a failure record keeps, each from the only kind of error that uses it: a code taken from
// anywhere else could be data (an identifier, a name, a postcode) that happened to fit.
const SQLSTATE = /^[0-9A-Z]{5}$/;
const NODE_SYSTEM_CODE = /^E[A-Z0-9_]{1,62}$/;
const NODE_INTERNAL_CODE = /^ERR_[A-Z0-9_]{1,60}$/;
const OWN_CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const MAX_CODE_LENGTH = 64;
// A class name as code declares one, without the $ that JavaScript allows (and bundlers use) but a record cannot hold.
const CLASS_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const UNKNOWN_FAILURE = 'unknown';

/**
 * How long to wait before the next attempt, after the given number of failed attempts (one or more): 30 seconds after
 * the first, doubling each time, at most one hour.
 */
export function retryDelayMs(failedAttempts: number): number {
  if (!Number.isInteger(failedAttempts) || failedAttempts < 1) {
    throw new Error('Invalid attempt count');
  }
  const doublings = Math.min(failedAttempts - 1, MAX_DOUBLINGS);
  return Math.min(FIRST_RETRY_DELAY_MS * 2 ** doublings, MAX_RETRY_DELAY_MS);
}

/** The error's code when it has one of the known shapes, from the kind of error that uses that shape; otherwise null. */
function knownCodeOf(error: object): string | null {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') {
    return null;
  }
  const { code } = error;
  if (error instanceof DatabaseError) {
    return SQLSTATE.test(code) ? code : null;
  }
  if (error instanceof CodedError) {
    return code.length <= MAX_CODE_LENGTH && OWN_CODE.test(code) ? code : null;
  }
  return NODE_SYSTEM_CODE.test(code) || NODE_INTERNAL_CODE.test(code) ? code : null;
}

/** The name of the class the value was made by, when it reads as one. */
function classNameOf(error: object): string | null {
  const name: unknown = error.constructor.name;
  return typeof name === 'string' && CLASS_NAME.test(name) ? name : null;
}

/**
 * What a failed handler or job records and logs about its error: a code of a known shape (a database SQLSTATE, a
 * Node.js system or internal code, or a snake-case code of our own CodedError classes), otherwise the name of the
 * error's class, otherwise unknown. Never the message, the error's name or any other code, which may hold personal
 * data, and never a stack. Always matches FAILURE_CODE_PATTERN, and reading the error never throws, even when its
 * properties do.
 */
export function failureCodeOf(error: unknown): string {
  const code = codeOrClassOf(error);
  return FAILURE_CODE_PATTERN.test(code) ? code : UNKNOWN_FAILURE;
}

/** The error's code of a known shape, or its class name, or unknown. */
function codeOrClassOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return UNKNOWN_FAILURE;
  }
  try {
    const code = knownCodeOf(error);
    if (code !== null) {
      return code;
    }
  } catch {
    // A code that cannot be read is not kept; the class name still can be.
  }
  try {
    return classNameOf(error) ?? UNKNOWN_FAILURE;
  } catch {
    return UNKNOWN_FAILURE;
  }
}
