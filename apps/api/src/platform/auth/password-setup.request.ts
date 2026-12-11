import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { MAX_SUBMITTED_PASSWORD_LENGTH } from './email-key';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './password-policy';

// A token is 43 characters. A longer bound, so a malformed token gets the same answer as an unknown one.
const MAX_TOKEN_LENGTH = 256;

/** A one-time password setup token, from the setup link's fragment, and the password to set with it. */
export class PasswordSetupRequest {
  @ApiProperty({
    type: String,
    maxLength: MAX_TOKEN_LENGTH,
    description: 'The token from the password setup link, after #token=.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_TOKEN_LENGTH)
  readonly token: string;

  /** Used exactly as sent: never trimmed or changed. The policy decides, so it is not bounded by the policy here. */
  @ApiProperty({
    type: String,
    format: 'password',
    maxLength: MAX_SUBMITTED_PASSWORD_LENGTH,
    description: `${String(MIN_PASSWORD_LENGTH)} to ${String(MAX_PASSWORD_LENGTH)} characters, counted as Unicode code points, not only spaces or other characters that show nothing, and not the account's email.`,
  })
  @IsString()
  @MaxLength(MAX_SUBMITTED_PASSWORD_LENGTH)
  readonly password: string;

  constructor(token: string, password: string) {
    this.token = token;
    this.password = password;
  }
}
