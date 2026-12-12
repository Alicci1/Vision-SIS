import { Global, Module } from '@nestjs/common';
import { WorkNames } from './work-name';

/** The app's one registry of event handler and job names, shared by Events and Jobs. */
@Global()
@Module({
  providers: [{ provide: WorkNames, useFactory: (): WorkNames => new WorkNames() }],
  exports: [WorkNames],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class WorkNamesModule {}
