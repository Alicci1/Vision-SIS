import { ApiProperty } from '@nestjs/swagger';
import { buildMessage, IsNotEmpty, IsString, MaxLength, ValidateBy } from 'class-validator';
import { hasControlCharacter } from './email-key';

// The longest address SMTP can carry (RFC 5321).
const MAX_EMAIL_LENGTH = 254;
// Bounds the work argon2 does for one request.
const MAX_PASSWORD_LENGTH = 1024;

/**
 * Refuses an email with a control character, a NUL above all, inside the whitespace the sign-in trims, before it can
 * reach the database.
 */
function HasNoControlCharacter(): PropertyDecorator {
  return ValidateBy({
    name: 'hasNoControlCharacter',
    validator: {
      validate: (value: unknown): boolean =>
        typeof value === 'string' && !hasControlCharacter(value),
      defaultMessage: buildMessage(
        (eachPrefix) => `${eachPrefix}$property must not contain a control character`,
      ),
    },
  });
}

/** An email and password, checked at the institution whose address the request was sent to. */
export class SignInRequest {
  @ApiProperty({ type: String, maxLength: MAX_EMAIL_LENGTH, example: 'ada@example.test' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_EMAIL_LENGTH)
  @HasNoControlCharacter()
  readonly email: string;

  /** Used exactly as sent: never trimmed or changed. Only argon2 reads it, so any character may be in it. */
  @ApiProperty({ type: String, maxLength: MAX_PASSWORD_LENGTH, format: 'password' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PASSWORD_LENGTH)
  readonly password: string;

  constructor(email: string, password: string) {
    this.email = email;
    this.password = password;
  }
}
