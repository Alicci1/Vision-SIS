import { IncomingMessage, STATUS_CODES } from 'node:http';
import { inspect } from 'node:util';
import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ApiError, ErrorResponse } from './error-response';

// Says nothing about the cause: database errors and stack traces stay in the log.
const INTERNAL_ERROR = new ErrorResponse({
  error: 'internal_error',
  message: STATUS_CODES[HttpStatus.INTERNAL_SERVER_ERROR] ?? 'Internal Server Error',
});
const FALLBACK_CLIENT_STATUS_TEXT = 'Bad Request';
const FIRST_SERVER_ERROR_STATUS = 500;

interface ErrorReply {
  readonly status: number;
  readonly body: ErrorResponse;
}

/** A client error from the framework (unknown route, malformed body): the standard status text, nothing more. */
function clientError(status: number): ErrorReply {
  const text = STATUS_CODES[status] ?? FALLBACK_CLIENT_STATUS_TEXT;
  const error = text.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return { status, body: new ErrorResponse({ error, message: text }) };
}

/** Method and path of the request, without the query string, which may hold personal data. */
function describeRequest(request: unknown): string {
  if (!(request instanceof IncomingMessage)) {
    return 'a request';
  }
  const [path = ''] = (request.url ?? '').split('?');
  return `${request.method ?? ''} ${path}`;
}

/**
 * Turns every error into the one error shape, { error, message, fields? }. A client error keeps its status.
 * Anything else is a 500 with a generic body, and its detail goes to the log. Request bodies are never logged.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const reply = this.toReply(exception, http.getRequest<unknown>());
    this.adapterHost.httpAdapter.reply(http.getResponse<unknown>(), reply.body, reply.status);
  }

  private toReply(exception: unknown, request: unknown): ErrorReply {
    if (exception instanceof HttpException && exception.getStatus() < FIRST_SERVER_ERROR_STATUS) {
      return exception instanceof ApiError
        ? { status: exception.getStatus(), body: exception.body }
        : clientError(exception.getStatus());
    }
    // The stack, not the whole error: a database error's other properties can quote row values.
    const detail =
      exception instanceof Error ? (exception.stack ?? exception.message) : inspect(exception);
    this.logger.error(`Unexpected error in ${describeRequest(request)}`, detail);
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: INTERNAL_ERROR };
  }
}
