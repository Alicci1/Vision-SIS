import type { Type } from '@nestjs/common';
import request from 'supertest';
import type { AppConfig, EnvSource } from '../../src/config/config';
import { AccountService } from '../../src/platform/auth/account.service';
import { Argon2PasswordHasher, PasswordHasher } from '../../src/platform/auth/password-hasher';
import { TotpChecker } from '../../src/platform/auth/totp-checker';
import { Clock } from '../../src/platform/clock/clock';
import { createDatabase } from '../../src/platform/db/pool';
import { SystemDb } from '../../src/platform/db/system-db';
import { TenantDb } from '../../src/platform/db/tenant-db';
import type { Database } from '../../src/platform/db/types';
import {
  overrideProvider,
  startTestApp,
  testConfig,
  type ProviderOverride,
  type TestApp,
} from './app';
import { TestClock } from './clock';
import { CountingPasswordHasher } from './counting-password-hasher';
import { CountingTotpChecker } from './counting-totp-checker';
import { failOnPoolError, startTestDb, type TestDb } from './db';
import { seedInstitution, type TestInstitution } from './tenancy';

export type Api = ReturnType<typeof request>;

/**
 * A running API on its own database, with a clock the test moves, a password hasher and a code checker that count
 * their checks, and two schools: cci and oak.
 */
export interface AuthFixture {
  readonly testDb: TestDb;
  /** The API's configuration, master key included, for a test that works beside the API, such as an operator command. */
  readonly config: AppConfig;
  readonly app: TestApp;
  readonly api: Api;
  readonly clock: TestClock;
  readonly systemDb: SystemDb;
  readonly tenantDb: TenantDb;
  /** SystemDb over the superuser connection, for writes the app role may not make, such as creating an account. */
  readonly superuserDb: SystemDb;
  /** TenantDb over the superuser connection, for institution-owned rows the app role may not write. */
  readonly superuserTenantDb: TenantDb;
  /** The app's password hasher: the real one, counting its checks. */
  readonly hasher: CountingPasswordHasher;
  /** The app's code checker: the real one, counting the codes it checks. */
  readonly totp: CountingTotpChecker;
  /** The app's own account service. */
  readonly accounts: AccountService;
  readonly cci: TestInstitution;
  readonly oak: TestInstitution;
  close(): Promise<void>;
}

/** How the fixture's API is configured, beyond what every test uses. */
export interface AuthFixtureOptions {
  /** Environment variables added to the test configuration, such as OIDC_ALLOW_INSECURE_ISSUER. */
  readonly env?: EnvSource;
  /** The app's clock. A TestClock standing at TEST_START when absent. */
  readonly clock?: TestClock;
  /** Further providers replaced for this app, such as the S3 client of a test store. */
  readonly overrides?: readonly ProviderOverride[];
}

async function closeAll(databases: readonly Database[], testDb: TestDb): Promise<void> {
  try {
    await Promise.all(databases.map((database) => database.destroy()));
  } finally {
    await testDb.stop();
  }
}

/**
 * Starts the database and the API, and seeds the schools CCI (cci.test.local) and Oak Academy (oak.test.local).
 * Modules given are mounted beside the app's, for test-only routes.
 */
export async function startAuthFixture(
  imports: Type<unknown>[] = [],
  options: AuthFixtureOptions = {},
): Promise<AuthFixture> {
  const testDb = await startTestDb();
  const databases: Database[] = [];
  try {
    const database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    databases.push(database);
    const superuserDatabase = createDatabase({
      url: testDb.adminUrl,
      onPoolError: failOnPoolError,
    });
    databases.push(superuserDatabase);
    const systemDb = new SystemDb(database);
    const tenantDb = new TenantDb(database);
    const cci = await seedInstitution(systemDb, { slug: 'cci', name: 'CCI' });
    const oak = await seedInstitution(systemDb, { slug: 'oak', name: 'Oak Academy' });
    const hasher = new CountingPasswordHasher(await Argon2PasswordHasher.create());
    const clock = options.clock ?? new TestClock();
    const totp = new CountingTotpChecker();
    const config = testConfig(testDb, options.env);
    const app = await startTestApp({
      config,
      imports,
      overrides: [
        overrideProvider(Clock, clock),
        overrideProvider(PasswordHasher, hasher),
        overrideProvider(TotpChecker, totp),
        ...(options.overrides ?? []),
      ],
    });
    return {
      testDb,
      config,
      app,
      api: request(app.server),
      clock,
      systemDb,
      tenantDb,
      superuserDb: new SystemDb(superuserDatabase),
      superuserTenantDb: new TenantDb(superuserDatabase),
      hasher,
      totp,
      accounts: app.get(AccountService),
      cci,
      oak,
      close: async (): Promise<void> => {
        try {
          await app.close();
        } finally {
          await closeAll(databases, testDb);
        }
      },
    };
  } catch (error: unknown) {
    await closeAll(databases, testDb);
    throw error;
  }
}
