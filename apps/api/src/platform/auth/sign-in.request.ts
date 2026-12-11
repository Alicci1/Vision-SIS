import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { MAX_EMAIL_LENGTH, MAX_SUBMITTED_PASSWORD_LENGTH } from './email-key';
import { HasNoControlCharacter } from './has-no-control-character';

/** An email and password, checked at the institution whose address the request was sent to. */
export class SignInRequest {
  @ApiProperty({ type: String, maxLength: MAX_EMAIL_LENGTH, example: 'ada@example.test' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_EMAIL_LENGTH)
  @HasNoControlCharacter()
  readonly email: string;

  /** Used exactly as sent: never trimmed or changed. Only argon2 reads it, so any character may be in it. */
  @ApiProperty({ type: String, maxLength: MAX_SUBMITTED_PASSWORD_LENGTH, format: 'password' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SUBMITTED_PASSWORD_LENGTH)
  readonly password: string;

  constructor(email: string, password: string) {
    this.email = email;
    this.password = password;
  }
}
