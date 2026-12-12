import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn } from 'class-validator';
import { IsDisplayName, NormalizeToNfc } from '../http/display-name';
import { IsFieldKey, IsOptions, NormalizeOptions } from './custom-field-fields';
import {
  CUSTOM_FIELD_ENTITIES,
  FIELD_DATA_TYPES,
  MAX_LABEL_LENGTH,
  RESERVED_FIELD_KEYS,
  type FieldOption,
} from './field-types';
import { FieldOptionResponse } from './custom-field.response';

/** A new custom field for one entity type of the institution. */
export class CreateCustomFieldRequest {
  @ApiProperty({ type: String, enum: CUSTOM_FIELD_ENTITIES })
  @IsIn(CUSTOM_FIELD_ENTITIES)
  readonly entityType: string;

  @ApiProperty({
    type: String,
    pattern: '^[a-z][a-z0-9_]{0,62}$',
    example: 'house_name',
    description: `Never reused at the institution for the entity type, not even after archiving. Not a name of a member of Object.prototype: ${RESERVED_FIELD_KEYS.join(', ')}.`,
  })
  @IsFieldKey()
  readonly key: string;

  @ApiProperty({
    type: String,
    maxLength: MAX_LABEL_LENGTH,
    example: 'House name',
    description: 'Stored in Unicode NFC. In the institution’s own words: not translated.',
  })
  @NormalizeToNfc()
  @IsDisplayName(MAX_LABEL_LENGTH)
  readonly label: string;

  @ApiProperty({
    type: String,
    enum: FIELD_DATA_TYPES,
    description:
      'Never changes. A number field holds a JSON number, a double with about 15 significant digits, so a longer number is stored rounded: it is not for money or for identifiers, which belong in a text field.',
  })
  @IsIn(FIELD_DATA_TYPES)
  readonly dataType: string;

  @ApiPropertyOptional({
    type: () => [FieldOptionResponse],
    description: 'Required for choice and multi_choice, and absent for every other data type.',
  })
  @NormalizeOptions()
  @IsOptions((request) =>
    request instanceof CreateCustomFieldRequest ? request.dataType : undefined,
  )
  readonly options?: FieldOption[];

  @ApiProperty({ type: Boolean, description: 'A record must have a value for the field.' })
  @IsBoolean()
  readonly required: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'Fixed once the field is made. Values are stored encrypted with the institution’s key, and are write-only for now: never returned or filtered on.',
  })
  @IsBoolean()
  readonly sensitive: boolean;

  constructor(
    entityType: string,
    key: string,
    label: string,
    dataType: string,
    required: boolean,
    sensitive: boolean,
    options?: FieldOption[],
  ) {
    this.entityType = entityType;
    this.key = key;
    this.label = label;
    this.dataType = dataType;
    this.required = required;
    this.sensitive = sensitive;
    this.options = options;
  }
}
