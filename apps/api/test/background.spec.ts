import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  CodedError,
  FAILURE_CODE_PATTERN,
  failureCodeOf,
  MAX_RETRY_DELAY_MS,
  retryDelayMs,
} from '../src/platform/background/retry';
import { isWorkName, workContext, WorkNames } from '../src/platform/background/work-name';
import { parseInstitutionId } from '../src/platform/ids';

const SECOND_MS = 1_000;

/** A database error with the given SQLSTATE, as pg reports one. */
function databaseError(code: string): DatabaseError {
  return Object.assign(new DatabaseError('duplicate key value', 0, 'error'), { code });
}

/** An error of our own with the given code. */
class OwnFailure extends CodedError {
  constructor(readonly code: string) {
    super('a message with data in it');
  }
}

describe('retryDelayMs', () => {
  it('doubles from 30 seconds with each failed attempt, up to one hour', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(retryDelayMs)).toEqual(
      [30, 60, 120, 240, 480, 960, 1920, 3600].map((seconds) => seconds * SECOND_MS),
    );
    expect(retryDelayMs(50)).toBe(MAX_RETRY_DELAY_MS);
  });

  it('refuses an attempt count below one', () => {
    expect(() => retryDelayMs(0)).toThrow('Invalid attempt count');
    expect(() => retryDelayMs(1.5)).toThrow('Invalid attempt count');
  });
});

describe('failureCodeOf', () => {
  it('keeps the codes of known shapes: SQLSTATE, Node.js system and internal codes, and our own codes', () => {
    expect(failureCodeOf(databaseError('23505'))).toBe('23505');
    expect(failureCodeOf(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBe(
      'ECONNREFUSED',
    );
    expect(
      failureCodeOf(Object.assign(new TypeError('bad'), { code: 'ERR_INVALID_ARG_TYPE' })),
    ).toBe('ERR_INVALID_ARG_TYPE');
    expect(failureCodeOf(new OwnFailure('planned_failure'))).toBe('planned_failure');
    expect(failureCodeOf(new OwnFailure('timeout'))).toBe('timeout');
  });

  it('gives the constructor name for any other code or name, never the message', () => {
    expect(failureCodeOf(new TypeError('a message with data in it'))).toBe('TypeError');
    expect(failureCodeOf(new Error('a message with data in it'))).toBe('Error');
    expect(
      failureCodeOf(Object.assign(new RangeError('x'), { code: 'not a code: it has spaces' })),
    ).toBe('RangeError');
    class CustomFailure extends Error {}
    expect(failureCodeOf(new CustomFailure('x'))).toBe('CustomFailure');
    // Shapes that could carry data are never taken from where they do not belong.
    expect(failureCodeOf({ code: '123-45-6789' })).toBe('Object');
    expect(failureCodeOf({ code: '90210' })).toBe('Object');
    // A code of a known shape is kept only from the kind of error that uses it.
    expect(failureCodeOf({ code: 'ECONNREFUSED' })).toBe('Object');
    expect(failureCodeOf({ code: 'planned_failure' })).toBe('Object');
    expect(failureCodeOf(Object.assign(new Error('x'), { code: 'jane.doe' }))).toBe('Error');
    expect(failureCodeOf(Object.assign(new Error('x'), { code: '90210' }))).toBe('Error');
    expect(failureCodeOf(Object.assign(new Error('x'), { name: 'Jane-Doe-1990-01-01' }))).toBe(
      'Error',
    );
    expect(failureCodeOf(new OwnFailure('Jane Doe'))).toBe('OwnFailure');
    expect(failureCodeOf(databaseError('jane'))).toBe('DatabaseError');
  });

  it('gives only what the failure records can hold: a class name with a $, as bundlers make, is unknown', () => {
    class Odd$Failure extends Error {}
    expect(failureCodeOf(new Odd$Failure('x'))).toBe('unknown');
    const $Leading = class extends Error {};
    expect(failureCodeOf(new $Leading('x'))).toBe('unknown');
    for (const code of ['23505', 'ECONNREFUSED', 'Error', 'unknown', 'planned_failure']) {
      expect(FAILURE_CODE_PATTERN.test(code)).toBe(true);
    }
    expect(FAILURE_CODE_PATTERN.test('Odd$Failure')).toBe(false);
  });

  it('gives unknown for anything that is not an object, and survives properties that throw', () => {
    expect(failureCodeOf('a thrown string with data')).toBe('unknown');
    expect(failureCodeOf(null)).toBe('unknown');
    expect(failureCodeOf(undefined)).toBe('unknown');
    expect(failureCodeOf(42)).toBe('unknown');
    expect(
      failureCodeOf({
        get code(): string {
          throw new Error('getter throws');
        },
      }),
    ).toBe('Object');
    expect(
      failureCodeOf({
        get constructor(): never {
          throw new Error('getter throws');
        },
      }),
    ).toBe('unknown');
    const unreadable = Object.defineProperty(new Error('x'), 'code', {
      get(): never {
        throw new Error('getter throws');
      },
    });
    expect(failureCodeOf(unreadable)).toBe('Error');
  });
});

describe('work names', () => {
  it('accepts lowercase words joined by hyphens, starting with a letter, at most 63 characters', () => {
    for (const name of ['a', 'rename-campus', 'sign-in-throttle-cleanup', `a${'b'.repeat(62)}`]) {
      expect(isWorkName(name)).toBe(true);
    }
    for (const name of ['', 'A', '1a', '-a', 'a_b', 'a.b', 'a b', `a${'b'.repeat(63)}`]) {
      expect(isWorkName(name)).toBe(false);
    }
  });

  it('builds the context a handler runs under: its institution, no account, its system actor', () => {
    const institutionId = parseInstitutionId('3f1d8a52-6a43-4a2e-9c55-0d2f4b1e7a90');
    expect(workContext(institutionId, 'rename-campus')).toEqual({
      institutionId,
      accountId: null,
      actor: 'system:rename-campus',
    });
    expect(() => workContext(institutionId, 'Bad Name')).toThrow('Invalid work name');
  });

  it('keeps each name for one handler or one job, and the runners names for the runners', () => {
    const names = new WorkNames();
    names.reserve('handler', 'notify');
    expect(() => {
      names.reserve('job', 'notify');
    }).toThrow('The name notify is already used by a handler');
    expect(() => {
      names.reserve('handler', 'Bad Name');
    }).toThrow('Invalid handler name');
    for (const reserved of ['event-dispatcher', 'job-runner', 'sign-in-throttle-cleanup', 'null']) {
      expect(() => {
        names.reserve('job', reserved);
      }).toThrow(`The name ${reserved} is reserved`);
    }
  });
});
