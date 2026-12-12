import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { IsUuid } from '../http/is-uuid';

// Longer than any expiry (digits) or signature (43 characters) the API issues; the signature check refuses the rest.
const MAX_PARAMETER_LENGTH = 256;

/** The file a route under /files/:id is about. */
export class FileParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}

/**
 * The query of a local store download URL, exactly as GET /files/:id/url issued it. Only bounded here: whether it
 * grants the file is the signature's to say, and every refusal is the same 404.
 */
export class FileContentQuery {
  @ApiPropertyOptional({
    type: String,
    description: 'When the URL stops working, in whole seconds since the Unix epoch.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly expires?: string;

  @ApiPropertyOptional({ type: String, description: 'The URL’s signature, in base64url.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly signature?: string;

  constructor(expires?: string, signature?: string) {
    this.expires = expires;
    this.signature = signature;
  }
}
