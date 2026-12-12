import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsString, MaxLength, ValidateIf } from 'class-validator';
import { IsFieldKey } from '../custom-fields/custom-field-fields';
import { IsDisplayName, NormalizeToNfc } from '../http/display-name';
import { IsUuid } from '../http/is-uuid';
import { RawRecord } from '../http/raw-record';
import { MAX_LONG_TEXT_LENGTH } from '../custom-fields/value-rules';
import { MAX_CAMPUS_NAME_LENGTH } from './campus-limits';
import { CanonicalTimeZone, IsTimeZone } from './time-zone-field';

// A code point is at most two code units: a longer query value cannot be a long text.
const MAX_FILTER_VALUE_LENGTH = MAX_LONG_TEXT_LENGTH * 2;

const NAME_DESCRIPTION = 'Stored in Unicode NFC.';
const ZONE_DESCRIPTION = 'An IANA time zone name, stored in its canonical form.';
const VALUES_DESCRIPTION =
  'Values of the institution’s live custom fields for campuses, by key. See /custom-fields. A key that is not such a field, whatever its name, is refused as unknown_field.';

/** A new campus of the institution. */
export class CreateCampusRequest {
  @ApiProperty({
    type: String,
    maxLength: MAX_CAMPUS_NAME_LENGTH,
    example: 'Main campus',
    description: NAME_DESCRIPTION,
  })
  @NormalizeToNfc()
  @IsDisplayName(MAX_CAMPUS_NAME_LENGTH)
  readonly name: string;

  @ApiProperty({ type: String, example: 'America/Los_Angeles', description: ZONE_DESCRIPTION })
  @CanonicalTimeZone()
  @IsTimeZone()
  readonly timeZone: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: `${VALUES_DESCRIPTION} Every required field needs a value.`,
  })
  @RawRecord()
  @ValidateIf((request: CreateCampusRequest) => request.customValues !== undefined)
  @IsObject()
  readonly customValues?: Record<string, unknown>;

  constructor(name: string, timeZone: string, customValues?: Record<string, unknown>) {
    this.name = name;
    this.timeZone = timeZone;
    this.customValues = customValues;
  }
}

/** A change to a campus. What is absent stays. */
export class UpdateCampusRequest {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_CAMPUS_NAME_LENGTH,
    description: NAME_DESCRIPTION,
  })
  @NormalizeToNfc()
  @ValidateIf((request: UpdateCampusRequest) => request.name !== undefined)
  @IsDisplayName(MAX_CAMPUS_NAME_LENGTH)
  readonly name?: string;

  @ApiPropertyOptional({ type: String, description: ZONE_DESCRIPTION })
  @CanonicalTimeZone()
  @ValidateIf((request: UpdateCampusRequest) => request.timeZone !== undefined)
  @IsTimeZone()
  readonly timeZone?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: `${VALUES_DESCRIPTION} A key left out keeps its value, and null clears it. Stored values of archived fields stay.`,
  })
  @RawRecord()
  @ValidateIf((request: UpdateCampusRequest) => request.customValues !== undefined)
  @IsObject()
  readonly customValues?: Record<string, unknown>;

  constructor(name?: string, timeZone?: string, customValues?: Record<string, unknown>) {
    this.name = name;
    this.timeZone = timeZone;
    this.customValues = customValues;
  }
}

/** The campus a route under /campuses/:id is about. */
export class CampusParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}

/** True when either half of the custom value filter is given: then both are needed. */
function isFiltering(request: ListCampusesRequest): boolean {
  return request.customKey !== undefined || request.customValue !== undefined;
}

/** The query of the list route: an optional exact filter on one custom value. */
export class ListCampusesRequest {
  @ApiPropertyOptional({
    type: String,
    description:
      'The key of a live custom field for campuses that is not sensitive. Needs customValue.',
  })
  @ValidateIf(isFiltering)
  @IsFieldKey()
  readonly customKey?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'The value to match, read as the field’s data type. For multi_choice: the campus has this option. Needs customKey.',
  })
  @ValidateIf(isFiltering)
  @IsString()
  @MaxLength(MAX_FILTER_VALUE_LENGTH)
  readonly customValue?: string;

  constructor(customKey?: string, customValue?: string) {
    this.customKey = customKey;
    this.customValue = customValue;
  }
}
