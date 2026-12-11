import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SupportGrantService } from './support-grant.service';
import { SupportGrantsController } from './support-grants.controller';

/**
 * The operator tier inside the API: the support grant routes, by which a school's administrator lets operator staff in.
 * Creating institutions and reading the global audit log are operator commands (src/cli), not routes.
 */
@Module({
  imports: [AuthModule],
  controllers: [SupportGrantsController],
  providers: [SupportGrantService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class OperatorModule {}
