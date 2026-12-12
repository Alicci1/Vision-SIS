import { Global, Module } from '@nestjs/common';
import { WorkNames } from '../background/work-name';
import { Clock } from '../clock/clock';
import { SystemDb } from '../db/system-db';
import { TenantDb } from '../db/tenant-db';
import { Dispatcher } from './dispatcher';
import { Events } from './events.service';

/**
 * Events for the whole app: any module publishes through Events and subscribes its handlers at start-up (onModuleInit),
 * and the worker runs the Dispatcher.
 */
@Global()
@Module({
  providers: [
    {
      provide: Events,
      useFactory: (clock: Clock, names: WorkNames): Events => new Events(clock, names),
      inject: [Clock, WorkNames],
    },
    {
      provide: Dispatcher,
      // The parameters are the inject list below, as Nest hands them over.
      useFactory: (
        tenantDb: TenantDb,
        systemDb: SystemDb,
        events: Events,
        clock: Clock,
      ): Dispatcher => new Dispatcher({ tenantDb, systemDb, events, clock }),
      inject: [TenantDb, SystemDb, Events, Clock],
    },
  ],
  exports: [Events, Dispatcher],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class EventsModule {}
