import {
  Module,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { SystemDb } from '../db/system-db';
import { BrandingController } from './branding.controller';
import { InstitutionResolver } from './institution-resolver';
import { TenancyMiddleware } from './tenancy.middleware';

// Every path under the global API prefix, which Nest adds, so no route runs before its institution is known.
const EVERY_PATH = '{*path}';

export interface TenancyOptions {
  /** Institutions are reached at `<slug>.<baseDomain>`. A lowercase hostname. */
  readonly baseDomain: string;
}

/** Resolves the institution of every request from its address, and serves the public branding route. */
@Module({})
export class TenancyModule implements NestModule {
  static forRoot(options: TenancyOptions): DynamicModule {
    return {
      module: TenancyModule,
      controllers: [BrandingController],
      providers: [
        {
          provide: InstitutionResolver,
          useFactory: (systemDb: SystemDb): InstitutionResolver =>
            new InstitutionResolver(systemDb, options.baseDomain),
          inject: [SystemDb],
        },
        TenancyMiddleware,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenancyMiddleware).forRoutes(EVERY_PATH);
  }
}
