import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { IsUuid } from '../http/is-uuid';
import { CUSTOM_FIELD_ENTITIES } from './field-types';

/** The query of the list route. */
export class ListCustomFieldsRequest {
  @ApiProperty({ type: String, enum: CUSTOM_FIELD_ENTITIES })
  @IsIn(CUSTOM_FIELD_ENTITIES)
  readonly entityType: string;

  constructor(entityType: string) {
    this.entityType = entityType;
  }
}

/** The custom field a route under /custom-fields/:id is about. */
export class CustomFieldParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}
