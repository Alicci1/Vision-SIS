import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';
import { MAX_CAMPUS_NAME_LENGTH } from './campus-limits';

/** A live campus of the institution. */
export class CampusResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, maxLength: MAX_CAMPUS_NAME_LENGTH, example: 'Main campus' })
  readonly name: string;

  @ApiProperty({ type: String, example: 'America/Los_Angeles' })
  readonly timeZone: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The values of its custom fields by key, archived fields included. Values of sensitive fields are never returned.',
  })
  readonly customValues: Readonly<Record<string, unknown>>;

  constructor(body: FieldsOf<CampusResponse>) {
    this.id = body.id;
    this.name = body.name;
    this.timeZone = body.timeZone;
    this.customValues = body.customValues;
  }
}

/** The institution's live campuses, in code-point order of name. */
export class CampusListResponse {
  @ApiProperty({ type: () => [CampusResponse] })
  readonly campuses: readonly CampusResponse[];

  constructor(body: FieldsOf<CampusListResponse>) {
    this.campuses = body.campuses;
  }
}
