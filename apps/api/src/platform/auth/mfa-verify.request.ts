import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

// Six ASCII digits, nothing around them: what an authenticator app shows.
const CODE_PATTERN = /^\d{6}$/;

/** A one-time code from the authenticator app, for the session the request is signed in with. */
export class MfaVerifyRequest {
  @ApiProperty({ type: String, pattern: CODE_PATTERN.source, example: '123456' })
  @IsString()
  @Matches(CODE_PATTERN, { message: '$property must be six digits' })
  readonly code: string;

  constructor(code: string) {
    this.code = code;
  }
}
