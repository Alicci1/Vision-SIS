import { IncomingMessage } from 'node:http';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/** The headers an upload's metadata travels in, by the property of UploadFileRequest each fills. */
export const UPLOAD_HEADERS = {
  name: 'x-file-name',
  contentType: 'x-file-content-type',
  ownerType: 'x-file-owner-type',
  ownerId: 'x-file-owner-id',
} as const;

/** The header's value when it was sent exactly once; undefined when it is missing or sent more than once. */
function single(req: IncomingMessage, header: string): string | undefined {
  // headersDistinct keeps every line of a header, where headers joins repeated ones with a comma.
  const values = req.headersDistinct[header];
  return values?.length === 1 ? values[0] : undefined;
}

/**
 * A route parameter: the upload's metadata headers as a plain object, for UploadFileRequest. Pass it the validation
 * pipe for custom decorators: the global pipe leaves custom parameters unchecked.
 */
export const UploadHeaders = createParamDecorator(
  (
    _data: unknown,
    context: ExecutionContext,
  ): Record<keyof typeof UPLOAD_HEADERS, string | undefined> => {
    const req: unknown = context.switchToHttp().getRequest();
    if (!(req instanceof IncomingMessage)) {
      throw new Error('UploadHeaders reads HTTP requests only');
    }
    return {
      name: single(req, UPLOAD_HEADERS.name),
      contentType: single(req, UPLOAD_HEADERS.contentType),
      ownerType: single(req, UPLOAD_HEADERS.ownerType),
      ownerId: single(req, UPLOAD_HEADERS.ownerId),
    };
  },
);
