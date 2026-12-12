import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { UnsupportedMediaTypeException } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import express, { type Express } from 'express';
import { limitJsonDepth } from './json-depth';

const JSON_MEDIA_TYPE = 'application/json';
const X_POWERED_BY = 'x-powered-by';

/** True when the request carries a body: a chunked one, or a Content-Length above zero. */
function hasBody(req: IncomingMessage): boolean {
  return (
    req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0
  );
}

function isJson(req: IncomingMessage): boolean {
  const [mediaType = ''] = (req.headers['content-type'] ?? '').split(';');
  return mediaType.trim().toLowerCase() === JSON_MEDIA_TYPE;
}

/**
 * Refuses a body that is not JSON with 415, through the global error filter. A form on another site can post
 * urlencoded, multipart or plain text without a CORS preflight, so the API reads JSON bodies only.
 */
function requireJsonBody(
  req: IncomingMessage,
  _res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  if (hasBody(req) && !isJson(req)) {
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
   * JSON only: Nest's default also parses urlencoded bodies. A body nested deeper than MAX_JSON_DEPTH is refused as
   * malformed (see json-depth.ts).
   */
  override registerParserMiddleware(_prefix?: string, rawBody?: boolean): void {
    this.use(requireJsonBody);
    this.useBodyParser('json', rawBody ?? false);
    this.use(limitJsonDepth);
  }
}
