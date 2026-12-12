import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CustomFieldsModule } from '../custom-fields/custom-fields.module';
import { CampusController } from './campus.controller';
import { CampusService } from './campus.service';

/** The campus routes under /campuses. */
@Module({
  imports: [AuthModule, CustomFieldsModule],
  controllers: [CampusController],
  providers: [CampusService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class CampusModule {}
