import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';

/** A new multi-factor secret, waiting for its first code to confirm the enrolment. Shown here and nowhere else. */
export class MfaEnrollResponse {
  @ApiProperty({
    type: String,
    description: 'An otpauth:// URL for an authenticator app, usually shown as a QR code.',
    example:
      'otpauth://totp/VisionSIS:ada%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=VisionSIS&algorithm=SHA1&digits=6&period=30',
  })
  readonly otpauthUrl: string;

  @ApiProperty({
    type: String,
    description:
      'The same secret in base32 (RFC 4648, no padding), for typing into the app by hand.',
    example: 'JBSWY3DPEHPK3PXP',
  })
  readonly secret: string;

  constructor(body: FieldsOf<MfaEnrollResponse>) {
    this.otpauthUrl = body.otpauthUrl;
    this.secret = body.secret;
  }
}
