import { Transform } from 'class-transformer';
import { ValidateBy } from 'class-validator';
import { isUuid } from '../ids';
import {
  cleanContentType,
  cleanFileName,
  decodeFileNameHeader,
  FILE_OWNER_TYPES,
  isFileOwnerType,
  MAX_CONTENT_TYPE_LENGTH,
  MAX_FILE_NAME_LENGTH,
} from './file-rules';

/** Request validation: the check, with a message that names the header and never repeats its value. */
function Checked(
  name: string,
  check: (value: unknown) => boolean,
  message: string,
): PropertyDecorator {
  return ValidateBy({ name, validator: { validate: check, defaultMessage: () => message } });
}

/** The upload's metadata, from its headers (see UploadHeaders), before validation. */
interface UploadFileFields {
  readonly name?: string;
  readonly contentType?: string;
  readonly ownerType?: string;
  readonly ownerId?: string;
}

/**
 * What an upload says about its file, sent in headers beside the bytes (the body), each once. The decorator UploadHeaders
 * reads them; the validation pipe builds and checks this class, and a header missing, sent twice or malformed is 400
 * naming the property.
 */
export class UploadFileRequest {
  /** X-File-Name: percent-encoded UTF-8, decoded and normalised to NFC. Metadata only. */
  @Transform(({ value }: { readonly value: unknown }) =>
    typeof value === 'string' ? (decodeFileNameHeader(value)?.normalize('NFC') ?? null) : value,
  )
  @Checked(
    'isFileName',
    (value) => typeof value === 'string' && cleanFileName(value) === value,
    `X-File-Name must be a file name of 1 to ${String(MAX_FILE_NAME_LENGTH)} characters, percent-encoded UTF-8, with no control or format characters`,
  )
  readonly name: string;

  /** X-File-Content-Type: a media type, stored in lowercase. */
  @Transform(({ value }: { readonly value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @Checked(
    'isMediaType',
    (value) => typeof value === 'string' && cleanContentType(value) === value,
    `X-File-Content-Type must be a media type such as application/pdf, with no parameters, of at most ${String(MAX_CONTENT_TYPE_LENGTH)} characters`,
  )
  readonly contentType: string;

  /** X-File-Owner-Type: one of FILE_OWNER_TYPES. */
  @Checked(
    'isFileOwnerType',
    isFileOwnerType,
    `X-File-Owner-Type must be one of: ${FILE_OWNER_TYPES.join(', ')}`,
  )
  readonly ownerType: string;

  /** X-File-Owner-Id: the owner's id, the school's own for institution. */
  @Checked('isUuid', isUuid, 'X-File-Owner-Id must be a UUID')
  readonly ownerId: string;

  // class-transformer builds the class with no arguments, then copies the headers onto it; each is validated after.
  constructor(fields: UploadFileFields = {}) {
    this.name = fields.name ?? '';
    this.contentType = fields.contentType ?? '';
    this.ownerType = fields.ownerType ?? '';
    this.ownerId = fields.ownerId ?? '';
  }
}
