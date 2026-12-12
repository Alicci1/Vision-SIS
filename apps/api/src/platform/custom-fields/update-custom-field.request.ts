import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, ValidateIf } from 'class-validator';
import { IsDisplayName, NormalizeToNfc } from '../http/display-name';
import { IsOptions, NormalizeOptions } from './custom-field-fields';
import { FieldOptionResponse } from './custom-field.response';
import { MAX_LABEL_LENGTH, type FieldOption } from './field-types';

/**
 * A change to a custom field: what is shown and checked. What the field is (entity type, key, data type, and whether it
 * is sensitive, which decides whether its values are stored encrypted) never changes: sending one is refused. What is
 * absent stays.
 */
export class UpdateCustomFieldRequest {
  @ApiPropertyOptional({ type: String, maxLength: MAX_LABEL_LENGTH })
  @NormalizeToNfc()
  @ValidateIf((request: UpdateCustomFieldRequest) => request.label !== undefined)
  @IsDisplayName(MAX_LABEL_LENGTH)
  readonly label?: string;

  @ApiPropertyOptional({ type: Boolean })
  @ValidateIf((request: UpdateCustomFieldRequest) => request.required !== undefined)
  @IsBoolean()
  readonly required?: boolean;

  @ApiPropertyOptional({
    type: () => [FieldOptionResponse],
    description:
      'The new choices of a choice or multi_choice field. A stored value that is no longer an option is refused on the next write of the record.',
  })
  @NormalizeOptions()
  @ValidateIf((request: UpdateCustomFieldRequest) => request.options !== undefined)
  @IsOptions()
  readonly options?: FieldOption[];

  constructor(label?: string, required?: boolean, options?: FieldOption[]) {
    this.label = label;
    this.required = required;
    this.options = options;
  }
}
