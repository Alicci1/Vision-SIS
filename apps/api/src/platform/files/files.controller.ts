import { IncomingMessage } from 'node:http';
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/require-permission.decorator';
import { ErrorResponse } from '../http/error-response';
import { bodyMediaType, OCTET_STREAM } from '../http/upload-route';
import { createValidationPipe } from '../http/validation.pipe';
import { parseFileId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { fileNotFound, httpErrorOf, payloadTooLarge } from './file-http-errors';
import { FILE_OWNER_TYPES, MAX_FILE_BYTES, MAX_FILE_NAME_LENGTH } from './file-rules';
import { FileNotFoundError } from './file-errors';
import { FileParams } from './file.request';
import { DownloadUrlResponse, UploadedFileResponse } from './file.response';
import { FileStore } from './file-store';
import { UploadFileRequest } from './upload-file.request';
import { UploadHeaders } from './upload-headers';

const HEADERS_PIPE = createValidationPipe({ customDecorators: true });
const INVALID =
  'validation_failed: a metadata header is missing, sent twice or malformed, named by its property (name, contentType, ownerType, ownerId); or the id is not a UUID.';
const TOO_LARGE = `payload_too_large: the body is larger than ${String(MAX_FILE_BYTES)} bytes (25 MiB). Answered before the body is read when Content-Length says so, else at the first byte past the limit.`;

/** The body's length as Content-Length declares it; null for a chunked body, which declares none. */
function declaredLength(req: IncomingMessage): number | null {
  const header = req.headers['content-length'];
  // Node has already refused a Content-Length that is not digits.
  return header === undefined ? null : Number(header);
}

/**
 * Reads and drops what is left of the request's body, so a client still sending it reads the answer and the connection
 * can be used again. A listener, not resume() alone: resume() does nothing while the body's reader is still attached, and
 * a data listener starts the flow as soon as it lets go.
 */
function discardRest(req: IncomingMessage): void {
  if (!req.complete && !req.destroyed) {
    req.on('data', () => undefined);
    req.resume();
  }
}

/**
 * A school's files. Uploading needs platform.file.write institution-wide, getting a download URL platform.file.read
 * institution-wide: scopes below the school come with the modules that own files. An operator under a support grant
 * holds both, and is recorded as its account and audited as operator:<id>. There is no list, archive or delete route.
 */
@Controller('files')
export class FilesController {
  constructor(private readonly files: FileStore) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('platform.file.write')
  @ApiConsumes(OCTET_STREAM)
  @ApiBody({
    description: `The file's bytes, at most ${String(MAX_FILE_BYTES)} (25 MiB), sent as application/octet-stream: the one body the API takes that is not JSON. Any other type is 415.`,
    schema: { type: 'string', format: 'binary' },
  })
  @ApiHeader({
    name: 'X-File-Name',
    required: true,
    description: `The file's name, percent-encoded UTF-8 (encodeURIComponent): 1 to ${String(MAX_FILE_NAME_LENGTH)} characters, stored in NFC, with no control or format characters. Metadata only.`,
  })
  @ApiHeader({
    name: 'X-File-Content-Type',
    required: true,
    description:
      'What the file is, a media type such as application/pdf with no parameters. Stored in lowercase; the bytes are never sniffed.',
  })
  @ApiHeader({ name: 'X-File-Owner-Type', required: true, enum: FILE_OWNER_TYPES })
  @ApiHeader({
    name: 'X-File-Owner-Id',
    required: true,
    description: 'The owner’s id: the school’s own for institution, a live campus’s for campus.',
  })
  @ApiCreatedResponse({ type: UploadedFileResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'not_found: the owner is not a live one of this school.',
  })
  @ApiPayloadTooLargeResponse({ type: ErrorResponse, description: TOO_LARGE })
  @ApiUnsupportedMediaTypeResponse({
    type: ErrorResponse,
    description: 'unsupported_media_type: the body is not application/octet-stream.',
  })
  async upload(
    @Req() req: IncomingMessage,
    @UploadHeaders(HEADERS_PIPE) metadata: UploadFileRequest,
  ): Promise<UploadedFileResponse> {
    // The body parser refuses other types on this path already; this holds for every spelling of it.
    if (bodyMediaType(req) !== OCTET_STREAM) {
      throw new UnsupportedMediaTypeException();
    }
    const length = declaredLength(req);
    if (length !== null && length > MAX_FILE_BYTES) {
      throw payloadTooLarge();
    }
    try {
      const { id } = await this.files.put(getContext(req), {
        name: metadata.name,
        contentType: metadata.contentType,
        ownerType: metadata.ownerType,
        ownerId: metadata.ownerId,
        body: req,
      });
      return new UploadedFileResponse({ id });
    } catch (error: unknown) {
      discardRest(req);
      throw httpErrorOf(error);
    }
  }

  @Get(':id/url')
  @RequirePermission('platform.file.read')
  @ApiOkResponse({ type: DownloadUrlResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'not_found: no stored, live file of this school has the id.',
  })
  async url(
    @Req() req: IncomingMessage,
    @Param() params: FileParams,
  ): Promise<DownloadUrlResponse> {
    try {
      const { url, expiresAt } = await this.files.issueDownloadUrl(
        getContext(req),
        parseFileId(params.id),
      );
      return new DownloadUrlResponse({ url, expiresAt: expiresAt.toISOString() });
    } catch (error: unknown) {
      throw error instanceof FileNotFoundError ? fileNotFound() : error;
    }
  }
}
