// How deep a parsed JSON body is nested, measured without recursion, so a body nested far deeper than the call stack is
// measured, not thrown on. Only objects and arrays count as levels. A body over the limit is refused before validation:
// http-body-depth.int.spec.ts.
import { describe, expect, it } from 'vitest';
import { MAX_JSON_DEPTH, nestedDeeperThan } from '../src/platform/http/json-depth';

/** A value of the given number of levels: arrays inside arrays, or objects inside objects, around a string. */
function nested(levels: number, kind: 'array' | 'object'): unknown {
  const text =
    kind === 'array'
      ? `${'['.repeat(levels)}"x"${']'.repeat(levels)}`
      : `${'{"a":'.repeat(levels)}"x"${'}'.repeat(levels)}`;
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

describe('the nesting depth of a JSON body', () => {
  it('is 32 levels at most', () => {
    expect(MAX_JSON_DEPTH).toBe(32);
  });

  it('counts objects and arrays, not the values in them', () => {
    expect(nestedDeeperThan('x', 0)).toBe(false);
    expect(nestedDeeperThan(null, 0)).toBe(false);
    expect(nestedDeeperThan({}, 0)).toBe(true);
    expect(nestedDeeperThan({}, 1)).toBe(false);
    expect(nestedDeeperThan({ a: [1, { b: 'c' }] }, 2)).toBe(true);
    expect(nestedDeeperThan({ a: [1, { b: 'c' }] }, 3)).toBe(false);
  });

  it('allows 32 levels of arrays or objects, and refuses 33', () => {
    for (const kind of ['array', 'object'] as const) {
      expect(nestedDeeperThan(nested(MAX_JSON_DEPTH, kind), MAX_JSON_DEPTH), kind).toBe(false);
      expect(nestedDeeperThan(nested(MAX_JSON_DEPTH + 1, kind), MAX_JSON_DEPTH), kind).toBe(true);
    }
  });

  it('measures a value nested far deeper than the call stack without throwing', () => {
    for (const kind of ['array', 'object'] as const) {
      expect(nestedDeeperThan(nested(200_000, kind), MAX_JSON_DEPTH), kind).toBe(true);
    }
  });

  it('looks into every branch, not only the first', () => {
    const wide = { a: 1, b: [2, 3], c: { d: nested(MAX_JSON_DEPTH, 'array') } };
    expect(nestedDeeperThan(wide, MAX_JSON_DEPTH)).toBe(true);
    expect(nestedDeeperThan(wide, MAX_JSON_DEPTH + 2)).toBe(false);
  });
});
