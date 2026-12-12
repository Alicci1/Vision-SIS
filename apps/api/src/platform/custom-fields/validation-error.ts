import { HttpStatus } from '@nestjs/common';
import { ApiError, ErrorResponse } from '../http/error-response';
import type { FieldReason } from './field-types';

/**
 * Custom values that were refused: a 400 whose fields name each bad key and give exactly one reason for it. A route that
 * holds the values under a property names it as the pathPrefix (customValues.), so the fields point into the request.
 */
export class ValidationError extends ApiError {
  /** Each refused key and why, as the key is written in the values. */
  readonly fields: Readonly<Record<string, FieldReason>>;

  constructor(fields: Readonly<Record<string, FieldReason>>, pathPrefix = '') {
    super(
      HttpStatus.BAD_REQUEST,
      new ErrorResponse({
        error: 'validation_failed',
        message: 'The custom values are not valid.',
        fields: Object.fromEntries(
          Object.entries(fields).map(([key, reason]) => [`${pathPrefix}${key}`, reason]),
        ),
      }),
    );
    this.fields = fields;
  }
}

/** A 400 for a request that is well formed but names something that cannot be used, with each property and why. */
export function invalidProperties(message: string, fields: Record<string, string>): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    new ErrorResponse({ error: 'validation_failed', message, fields }),
  );
}
