// The audit trigger records only actors written in visible ASCII, so an actor with a hidden or look-alike character
// (a non-breaking or zero-width space, a Cyrillic letter) can never stand in the log beside the real one.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountActor, ANONYMOUS_ACTOR, operatorActor, systemActor } from '../src/platform/actor';
import { AuditService } from '../src/platform/audit/audit.service';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { TenantDb } from '../src/platform/db/tenant-db';
import type { Database } from '../src/platform/db/types';
import { parseAccountId } from '../src/platform/ids';
import { failOnPoolError, startTestDb, type TestDb } from './helpers/db';
import { createCampus, ctxFor, seedInstitution, type TestInstitution } from './helpers/tenancy';

describe('audit actor format', () => {
  let testDb: TestDb;
  let database: Database;
  let tenantDb: TenantDb;
  let school: TestInstitution;

  beforeAll(async () => {
    testDb = await startTestDb();
    database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    tenantDb = new TenantDb(database);
    school = await seedInstitution(new SystemDb(database));
  });

  afterAll(async () => {
    try {
      await database.destroy();
    } finally {
      await testDb.stop();
    }
  });

  it.each([
    ['a non-breaking space', 'system:test '],
    ['a zero-width space', 'system:te​st'],
    ['a Cyrillic letter', 'account:аda'],
    ['an inner space', 'system:nightly import'],
    ['a line break', 'system:nightly\nimport'],
  ])('refuses a change whose actor has %s', async (_case, actor) => {
    await expect(createCampus(tenantDb, { ...ctxFor(school), actor }, 'x')).rejects.toThrow(
      /audit actor invalid/,
    );
  });

  it.each([
    ['a non-breaking space', ' '],
    ['a zero-width space', '​'],
  ])('refuses a change whose actor is only %s', async (_case, actor) => {
    // Whether the database's locale counts it as whitespace decides which of the two refusals applies.
    await expect(createCampus(tenantDb, { ...ctxFor(school), actor }, 'x')).rejects.toThrow(
      /audit actor (missing|invalid)/,
    );
  });

  it('records every actor the actor helpers build', async () => {
    const accountId = parseAccountId(randomUUID());
    const actors = [
      ANONYMOUS_ACTOR,
      accountActor(accountId),
      operatorActor(accountId),
      systemActor('nightly-import'),
    ];
    const audit = new AuditService(tenantDb);
    for (const actor of actors) {
      const id = await createCampus(tenantDb, { ...ctxFor(school), actor }, 'Recorded');
      const history = await audit.history(ctxFor(school), 'platform.campus', id);
      expect(history.map((entry) => entry.actor)).toEqual([actor]);
    }
  });
});
