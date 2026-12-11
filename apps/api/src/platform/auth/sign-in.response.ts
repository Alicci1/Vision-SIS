import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';

/** A successful sign-in. The session cookie is set with it. */
export class SignInResponse {
  @ApiProperty({
    type: Boolean,
    description: 'True when the account must pass multi-factor sign-in before using the session.',
    example: false,
  })
  readonly mfaRequired: boolean;

  constructor(body: FieldsOf<SignInResponse>) {
    this.mfaRequired = body.mfaRequired;
  }
}
