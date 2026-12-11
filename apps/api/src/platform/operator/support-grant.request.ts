import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from 'class-validator';
import { MAX_EMAIL_LENGTH } from '../auth/email-key';
import { HasNoControlCharacter } from '../auth/has-no-control-character';
import { IsUuid } from '../http/is-uuid';
import { MAX_GRANT_HOURS, MIN_GRANT_HOURS } from './support-grant-hours';

/** A support grant to give: which operator account may enter the institution, and for how many hours from now. */
export class CreateSupportGrantRequest {
  @ApiProperty({
    type: String,
    maxLength: MAX_EMAIL_LENGTH,
    example: 'support@operator.example.test',
    description:
      "The operator account's email, matched as sign-in matches it: trimmed, ignoring case.",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_EMAIL_LENGTH)
  @HasNoControlCharacter()
  readonly operatorEmail: string;

  @ApiProperty({
    type: 'integer',
    minimum: MIN_GRANT_HOURS,
    maximum: MAX_GRANT_HOURS,
    example: 4,
    description: 'How long the grant lasts, in whole hours from now.',
  })
  @IsInt()
  @Min(MIN_GRANT_HOURS)
  @Max(MAX_GRANT_HOURS)
  readonly hours: number;

  constructor(operatorEmail: string, hours: number) {
    this.operatorEmail = operatorEmail;
    this.hours = hours;
  }
}

/** The support grant a route under /support-grants/:id is about. */
export class SupportGrantParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}
