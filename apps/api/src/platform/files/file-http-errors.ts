import { BadRequestException, HttpStatus } from '@nestjs/common';
import { ApiError, ErrorResponse } from '../http/error-response';
import { FileInputError, FileNotFoundError, FileUploadError } from './file-errors';
import { MAX_FILE_BYTES } from './file-rules';

/** No stored, live file of this school has the id, or the download URL does not grant it: every case alike. */
export const FILE_NOT_FOUND = new ErrorResponse({
  error: 'not_found',
  message: 'No such file at this institution.',
});
/** The owner named is not a live one of this school: archived, unknown or another school's alike. */
export const OWNER_NOT_FOUND = new ErrorResponse({
  error: 'not_found',
  message: 'No such owner at this institution.',
});
/** The body is larger than the largest file stored. */
export const PAYLOAD_TOO_LARGE = new ErrorResponse({
  error: 'payload_too_large',
  message: `A file may be at most ${String(MAX_FILE_BYTES)} bytes (25 MiB).`,
});

/** The 404 for a file. */
export function fileNotFound(): ApiError {
  return new ApiError(HttpStatus.NOT_FOUND, FILE_NOT_FOUND);
}

/** The 413 for a body past MAX_FILE_BYTES. */
export function payloadTooLarge(): ApiError {
  return new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, PAYLOAD_TOO_LARGE);
}

/**
 * The answer to an error from FileStore: 413 for a body too large, 400 for a body that failed while it was read, 404 for
 * an owner or file that is not here, 400 naming a field that is not valid. Anything else is returned as it is, for the
 * error filter to answer 500 and log.
 */
export function httpErrorOf(error: unknown): unknown {
  if (error instanceof FileUploadError) {
    return error.failure === 'payload_too_large' ? payloadTooLarge() : new BadRequestException();
  }
  if (error instanceof FileNotFoundError) {
    return new ApiError(
      HttpStatus.NOT_FOUND,
      error.subject === 'owner' ? OWNER_NOT_FOUND : FILE_NOT_FOUND,
    );
  }
  if (error instanceof FileInputError) {
    return new ApiError(
      HttpStatus.BAD_REQUEST,
      new ErrorResponse({
        error: 'validation_failed',
        message: 'The request is not valid.',
        fields: { [error.field]: `${error.field} is not valid` },
      }),
    );
  }
  return error;
}
