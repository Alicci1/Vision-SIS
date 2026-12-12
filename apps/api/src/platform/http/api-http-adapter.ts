import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { UnsupportedMediaTypeException } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import express, { type Express } from 'express';
import { limitJsonDepth } from './json-depth';
import { bodyMediaType, isFileUpload, OCTET_STREAM } from './upload-route';

const JSON_MEDIA_TYPE = 'application/json';
const X_POWERED_BY = 'x-powered-by';

/** True when the request carries a body: a chunked one, or a Content-Length above zero. */
function hasBody(req: IncomingMessage): boolean {
  return (
    req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0
  );
}

/**
 * The one type of body the request's route takes. JSON everywhere but the upload route, POST /api/v1/files, the one
 * exception (Task 13): its body is the file's bytes, as application/octet-stream and nothing else, multipart and JSON
 * included. The exception is safe for the same reason the rule is needed. A page on another origin can send a form
 * (urlencoded, multipart or plain text) without a CORS preflight, with the person's cookie. But application/octet-stream
 * is not a type a form can send, and the upload's metadata travels in custom headers (X-File-*): either one makes the
 * browser ask first with a CORS preflight, which the API never answers. So no page on another origin, a sibling school's
 * address on the same site included, can send an upload with the person's cookie.
 */
function acceptedBodyType(req: IncomingMessage): string {
  return isFileUpload(req) ? OCTET_STREAM : JSON_MEDIA_TYPE;
}

/** Refuses a body of any other type than its route takes (acceptedBodyType) with 415, through the error filter. */
function requireAcceptedBody(
  req: IncomingMessage,
  _res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  if (hasBody(req) && bodyMediaType(req) !== acceptedBodyType(req)) {
    next(new UnsupportedMediaTypeException());
    return;
  }
  next();
}

/**
 * The Express adapter with the HTTP settings of the API. main.ts and the tests both build the app on it.
 * HTTPS ends before the API, so the adapter's HTTPS and connection-closing options are not used.
 */
export class ApiHttpAdapter extends ExpressAdapter {
  private constructor(private readonly expressApp: Express) {
    super(expressApp);
  }

  static create(): ApiHttpAdapter {
    const expressApp = express();
    // Responses do not name the framework.
    expressApp.disable(X_POWERED_BY);
    return new ApiHttpAdapter(expressApp);
  }

  /**
   * Node answers an HTTP/1.1 request without a Host header with a bare 400 before the app sees it. Without that
   * check the request reaches the tenancy middleware, which answers 404 in the error shape like any unknown host.
   */
  override initHttpServer(): void {
    this.setHttpServer(createServer({ requireHostHeader: false }, this.expressApp));
  }

  /**
   * JSON only, but for the upload route's bytes, which no parser reads (see acceptedBodyType): Nest's default also
   * parses urlencoded bodies. A body nested deeper than MAX_JSON_DEPTH is refused as malformed (see json-depth.ts).
   */
  override registerParserMiddleware(_prefix?: string, rawBody?: boolean): void {
    this.use(requireAcceptedBody);
    this.useBodyParser('json', rawBody ?? false);
    this.use(limitJsonDepth);
  }
}
