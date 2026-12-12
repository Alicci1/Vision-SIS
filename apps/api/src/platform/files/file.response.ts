import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';

/** A file just stored. */
export class UploadedFileResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  constructor(body: FieldsOf<UploadedFileResponse>) {
    this.id = body.id;
  }
}

/** A URL that downloads a file, until it expires. */
export class DownloadUrlResponse {
  @ApiProperty({
    type: String,
    description:
      'Downloads the file as an attachment. Root-relative, at the school’s own address, for the local store; a presigned S3 URL for the S3 store. Needs no session: share it with care.',
  })
  readonly url: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the URL stops working: 300 seconds from the whole second it was issued in.',
  })
  readonly expiresAt: string;

  constructor(body: FieldsOf<DownloadUrlResponse>) {
    this.url = body.url;
    this.expiresAt = body.expiresAt;
  }
}
