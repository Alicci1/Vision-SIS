import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';

/** What the web app needs to brand itself for an institution before anyone signs in. */
export class BrandingResponse {
  @ApiProperty({ type: String, example: 'CCI' })
  readonly name: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Absolute http or https address of the logo. Null when none is set: show no logo.',
    example: 'https://cci.example.edu/logo.svg',
  })
  readonly logoUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Primary colour as #rrggbb. Null when none is set: use the default colour.',
    example: '#0c6b68',
  })
  readonly primaryColor: string | null;

  @ApiProperty({ type: String, description: 'BCP 47 language tag.', example: 'en-US' })
  readonly locale: string;

  constructor(body: FieldsOf<BrandingResponse>) {
    this.name = body.name;
    this.logoUrl = body.logoUrl;
    this.primaryColor = body.primaryColor;
    this.locale = body.locale;
  }
}
