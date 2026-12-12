import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CustomFieldDefinitions } from './custom-field-definition.service';
import { CustomFields } from './custom-fields.service';
import { CustomFieldsController } from './custom-fields.controller';

/** The custom field routes under /custom-fields, and CustomFields, which later modules use to check custom values. */
@Module({
  imports: [AuthModule],
  controllers: [CustomFieldsController],
  providers: [CustomFields, CustomFieldDefinitions],
  exports: [CustomFields],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class CustomFieldsModule {}
