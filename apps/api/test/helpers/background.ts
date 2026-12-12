import { sql } from 'kysely';
import { z } from 'zod';
import { CodedError } from '../../src/platform/background/retry';
import { createDatabase } from '../../src/platform/db/pool';
import { SystemDb } from '../../src/platform/db/system-db';
import { TenantDb } from '../../src/platform/db/tenant-db';
import type { Database, Tx } from '../../src/platform/db/types';
import { failOnPoolError, startTestDb, type TestDb } from './db';

/** A migrated database with an app-role pool, and TenantDb and SystemDb over it. */
export interface BackgroundFixture {
  readonly testDb: TestDb;
  readonly database: Database;
  readonly tenantDb: TenantDb;
  readonly systemDb: SystemDb;
  close(): Promise<void>;
}

/** Starts the database and the app-role pool of an events, jobs or worker test file. */
export async function startBackgroundFixture(): Promise<BackgroundFixture> {
  const testDb = await startTestDb();
  const database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
  return {
    testDb,
    database,
    tenantDb: new TenantDb(database),
    systemDb: new SystemDb(database),
    close: async (): Promise<void> => {
      try {
        await database.destroy();
      } finally {
        await testDb.stop();
      }
    },
  };
}

const transactionIdSchema = z.object({ id: z.string() });

/** The id of the transaction trx runs in, so a test can tell whether two runs share one. */
export async function transactionId(trx: Tx): Promise<string> {
  const { rows } = await sql<{ id: string }>`select txid_current()::text as id`.execute(trx);
  return transactionIdSchema.parse(rows[0]).id;
}

/** An error a handler or a job throws on purpose, with a code of our own that failure records keep. */
export class PlannedFailure extends CodedError {
  readonly code = 'planned_failure';

  constructor(message = 'planned failure') {
    super(message);
    this.name = 'PlannedFailure';
  }
}
