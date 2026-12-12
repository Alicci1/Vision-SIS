import type { IncomingMessage } from 'node:http';

/** The file routes, under the API prefix. */
export const FILES_PATH = '/api/v1/files';
/** The media type of a file's bytes, the one body that is not JSON. */
export const OCTET_STREAM = 'application/octet-stream';

/** The media type a request's body is sent as, lowercase and without parameters; empty when it names none. */
export function bodyMediaType(req: IncomingMessage): string {
  const [mediaType = ''] = (req.headers['content-type'] ?? '').split(';');
  return mediaType.trim().toLowerCase();
}

/** True for the upload route, POST /api/v1/files exactly, by its path without the query. */
export function isFileUpload(req: IncomingMessage): boolean {
  const [path = ''] = (req.url ?? '').split('?');
  return req.method === 'POST' && path === FILES_PATH;
}
