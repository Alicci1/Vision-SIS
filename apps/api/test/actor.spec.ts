import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { accountActor, ANONYMOUS_ACTOR, operatorActor, systemActor } from '../src/platform/actor';
import { parseAccountId } from '../src/platform/ids';

// What the audit trigger accepts: visible ASCII only.
const VISIBLE_ASCII = /^[!-~]+$/;

describe('actors', () => {
  const accountId = parseAccountId(randomUUID());

  it('names a signed-in account, an operator and a background job', () => {
    expect(accountActor(accountId)).toBe(`account:${accountId}`);
    expect(operatorActor(accountId)).toBe(`operator:${accountId}`);
    expect(systemActor('crypto')).toBe('system:crypto');
    expect(systemActor('events.dispatch-2')).toBe('system:events.dispatch-2');
    expect(ANONYMOUS_ACTOR).toBe('anonymous');
  });

  it('builds only actors the audit trigger accepts', () => {
    for (const actor of [
      accountActor(accountId),
      operatorActor(accountId),
      systemActor('job_1'),
      ANONYMOUS_ACTOR,
    ]) {
      expect(actor).toMatch(VISIBLE_ASCII);
    }
  });

  it.each(['', 'Nightly', 'nightly import', '-nightly', 'a:b', 'te​st', 'café'])(
    'refuses the job name %j',
    (name) => {
      expect(() => systemActor(name)).toThrow('Invalid system actor name');
    },
  );
});
