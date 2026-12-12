import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';
import { CUSTOM_FIELD_ENTITIES, FIELD_DATA_TYPES, MAX_LABEL_LENGTH } from './field-types';

/** One choice of a choice field. */
export class FieldOptionResponse {
  @ApiProperty({ type: String, example: 'north' })
  readonly value: string;

  @ApiProperty({ type: String, example: 'North' })
  readonly label: string;

  constructor(body: FieldsOf<FieldOptionResponse>) {
    this.value = body.value;
    this.label = body.label;
  }
}

/** A live custom field of the institution. */
export class CustomFieldResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, enum: CUSTOM_FIELD_ENTITIES })
  readonly entityType: string;

  @ApiProperty({ type: String, example: 'house_name' })
  readonly key: string;

  @ApiProperty({ type: String, maxLength: MAX_LABEL_LENGTH, example: 'House name' })
  readonly label: string;

  @ApiProperty({ type: String, enum: FIELD_DATA_TYPES })
  readonly dataType: string;

  @ApiProperty({ type: () => [FieldOptionResponse], nullable: true })
  readonly options: readonly FieldOptionResponse[] | null;

  @ApiProperty({ type: Boolean })
  readonly required: boolean;

  @ApiProperty({ type: Boolean })
  readonly sensitive: boolean;

  constructor(body: FieldsOf<CustomFieldResponse>) {
    this.id = body.id;
    this.entityType = body.entityType;
    this.key = body.key;
    this.label = body.label;
    this.dataType = body.dataType;
    this.options = body.options;
    this.required = body.required;
    this.sensitive = body.sensitive;
  }
}

/** The live custom fields of one entity type, in key order. */
export class CustomFieldListResponse {
  @ApiProperty({ type: () => [CustomFieldResponse] })
  readonly definitions: readonly CustomFieldResponse[];

  constructor(body: FieldsOf<CustomFieldListResponse>) {
    this.definitions = body.definitions;
  }
}
