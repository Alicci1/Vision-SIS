import { Global, Module } from '@nestjs/common';
import { WorkNames } from '../background/work-name';
import { Clock } from '../clock/clock';
import { SystemDb } from '../db/system-db';
import { TenantDb } from '../db/tenant-db';
import { JobRunner } from './job-runner';
import { Jobs } from './jobs.service';

/**
 * Background jobs for the whole app: any module registers its jobs at start-up (onModuleInit) and enqueues through Jobs,
 * and the worker runs the JobRunner.
 */
@Global()
@Module({
  providers: [
    {
      provide: Jobs,
      useFactory: (tenantDb: TenantDb, clock: Clock, names: WorkNames): Jobs =>
        new Jobs(tenantDb, clock, names),
      inject: [TenantDb, Clock, WorkNames],
    },
    {
      provide: JobRunner,
      // The parameters are the inject list below, as Nest hands them over.
      useFactory: (tenantDb: TenantDb, systemDb: SystemDb, jobs: Jobs, clock: Clock): JobRunner =>
        new JobRunner({ tenantDb, systemDb, jobs, clock }),
      inject: [TenantDb, SystemDb, Jobs, Clock],
    },
  ],
  exports: [Jobs, JobRunner],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class JobsModule {}
