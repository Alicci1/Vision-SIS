import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { createDatabase } from './pool';
import { SystemDb } from './system-db';
import { TenantDb } from './tenant-db';
import type { Database } from './types';

// Not exported from the module: other code reaches the database only through TenantDb and SystemDb.
const DATABASE = Symbol('Database');

export interface DbModuleOptions {
  /** Connection URL for the app role. */
  readonly url: string;
}

/** The connection pool, and TenantDb and SystemDb over it, for the whole app. Closes the pool on shutdown. */
@Module({})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  static forRoot(options: DbModuleOptions): DynamicModule {
    return {
      module: DbModule,
      global: true,
      providers: [
        {
          provide: DATABASE,
          useFactory: (): Database => {
            const logger = new Logger('Database');
            return createDatabase({
              url: options.url,
              // A dropped connection is logged and the pool replaces it; the process keeps running.
              onPoolError: (error) => {
                logger.error('Pooled connection failed', error.stack ?? error.message);
              },
            });
          },
        },
        {
          provide: TenantDb,
          useFactory: (db: Database): TenantDb => new TenantDb(db),
          inject: [DATABASE],
        },
        {
          provide: SystemDb,
          useFactory: (db: Database): SystemDb => new SystemDb(db),
          inject: [DATABASE],
        },
      ],
      exports: [TenantDb, SystemDb],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
