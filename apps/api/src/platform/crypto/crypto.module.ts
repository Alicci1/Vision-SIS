import { Module, type DynamicModule } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db';
import { Crypto } from './crypto.service';
import type { MasterKey } from './master-key';

export interface CryptoModuleOptions {
  /** The master key from the configuration. */
  readonly masterKey: MasterKey;
}

/** Crypto for the whole app, over the app's TenantDb and the configured master key. */
@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only builds its dynamic module
export class CryptoModule {
  static forRoot(options: CryptoModuleOptions): DynamicModule {
    return {
      module: CryptoModule,
      global: true,
      providers: [
        {
          provide: Crypto,
          useFactory: (tenantDb: TenantDb): Crypto => new Crypto(tenantDb, options.masterKey),
          inject: [TenantDb],
        },
      ],
      exports: [Crypto],
    };
  }
}
