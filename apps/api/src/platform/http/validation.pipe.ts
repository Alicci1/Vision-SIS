import { HttpStatus, ValidationPipe, type ValidationError } from '@nestjs/common';
import { ApiError, ErrorResponse } from './error-response';
import { keepRawRecords } from './raw-record';

function collectFields(
  errors: readonly ValidationError[],
  parentPath: string,
  fields: Map<string, string>,
): void {
  for (const error of errors) {
    const path = parentPath === '' ? error.property : `${parentPath}.${error.property}`;
    // One message per property is enough for a form. class-validator's messages name the property, not its value.
    const [message] = Object.values(error.constraints ?? {});
    if (message !== undefined) {
      fields.set(path, message);
    }
    collectFields(error.children ?? [], path, fields);
  }
}

function validationFailed(errors: ValidationError[]): ApiError {
  // Collected in a Map and copied with fromEntries, so a property named __proto__ stays a plain key.
  const fields = new Map<string, string>();
  collectFields(errors, '', fields);
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    new ErrorResponse({
      error: 'validation_failed',
      message: 'The request is not valid.',
      fields: Object.fromEntries(fields),
    }),
  );
}

/** Nest's validation pipe, which keeps the raw records of a request (see raw-record.ts) before it strips prototype keys. */
class ApiValidationPipe extends ValidationPipe {
  protected override stripProtoKeys(value: unknown): void {
    keepRawRecords(value);
    super.stripProtoKeys(value);
  }
}

/** Settings of a validation pipe beyond the global one's. */
export interface ValidationPipeOptions {
  /**
   * Validates the values of custom parameter decorators too, such as UploadHeaders. Only for a pipe passed to such a
   * decorator: the global pipe leaves them alone.
   */
  readonly customDecorators?: boolean;
}

/**
 * Validates every request against its request class before the handler runs. A property the class does not
 * declare is rejected, not dropped, so a misspelt or unexpected field is never silently ignored.
 * class-transformer builds the request class by calling its constructor with no arguments and then copying the
 * request's properties, so a request class's constructor may only assign its parameters to its properties.
 */
export function createValidationPipe(options: ValidationPipeOptions = {}): ValidationPipe {
  return new ApiValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    validateCustomDecorators: options.customDecorators ?? false,
    exceptionFactory: validationFailed,
  });
}
