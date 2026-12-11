import { HttpException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { FieldsOf } from './fields-of';

/** The body of every error response from the API. */
export class ErrorResponse {
  /** A stable code the web app can act on, for example not_found or validation_failed. */
  @ApiProperty({ type: String, example: 'not_found' })
  readonly error: string;

  /** A short description for developers. The web app shows its own translated text for the code. */
  @ApiProperty({ type: String, example: 'Not Found' })
  readonly message: string;

  /** For validation errors: each rejected request property and what is wrong with it. */
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  readonly fields?: Record<string, string>;

  constructor(body: FieldsOf<ErrorResponse>) {
    this.error = body.error;
    this.message = body.message;
    if (body.fields !== undefined) {
      this.fields = body.fields;
    }
  }
}

/** An error whose response body the code chooses. The global error filter sends the body as it is. */
export class ApiError extends HttpException {
  constructor(
    status: number,
    readonly body: ErrorResponse,
  ) {
    super(body, status);
  }
}
