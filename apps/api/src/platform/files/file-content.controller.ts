import { IncomingMessage, ServerResponse } from 'node:http';
import { Controller, Get, Param, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Clock } from '../clock/clock';
import { ErrorResponse } from '../http/error-response';
import { parseFileId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { fileNotFound } from './file-http-errors';
import { attachmentDisposition } from './file-rules';
import { FileContentQuery, FileParams } from './file.request';
import { FileStore } from './file-store';
import { LocalFileStore } from './local-file-store';

// Whole seconds since the Unix epoch, as the URL was issued with.
const EXPIRES_TEXT = /^\d{1,15}$/;
// Served as an attachment that no browser may run, sniff into something else, frame, or keep a copy of.
const SAFE_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cache-Control': 'private, no-store',
};

function expiresOf(text: string | undefined): number | null {
  return text !== undefined && EXPIRES_TEXT.test(text) ? Number(text) : null;
}

/**
 * The local store's downloads, at the URLs GET /files/:id/url issues: root-relative, at the school's own address. The URL
 * is the capability, so the route needs no session; its signature binds the school resolved from the Host header, the
 * file and the expiry, by the app's clock. A bad, expired or another school's signature, or a file not stored and live,
 * is the same 404. Mounted only when FILE_STORE is local. The error filter logs paths without their query, so a
 * signature is never logged.
 */
@Controller('files')
export class FileContentController {
  constructor(
    private readonly files: FileStore,
    private readonly local: LocalFileStore,
    private readonly clock: Clock,
  ) {}

  @Get(':id/content')
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({
    description:
      'The file’s bytes, as the type it was stored with, as an attachment named in RFC 8187 form, with nosniff, a sandboxing Content-Security-Policy and Cache-Control: private, no-store.',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description:
      'not_found: the URL does not grant a stored, live file of this school, for any reason.',
  })
  async content(
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param() params: FileParams,
    @Query() query: FileContentQuery,
  ): Promise<StreamableFile> {
    const ctx = getContext(req);
    const fileId = parseFileId(params.id);
    const expires = expiresOf(query.expires);
    // The claim as the URL spells it: the signature is over the id exactly as it was issued, the row's own.
    const claim = { institutionId: ctx.institutionId, fileId };
    if (
      expires === null ||
      query.signature === undefined ||
      !this.local.allows({ ...claim, expires }, query.signature, this.clock.now())
    ) {
      throw fileNotFound();
    }
    const file = await this.files.findDownloadable(ctx, fileId);
    if (file === null) {
      throw fileNotFound();
    }
    // The bytes are under the row's own key, whatever the URL's spelling.
    const body = await this.local.open(file.key);
    for (const [name, value] of Object.entries(SAFE_HEADERS)) {
      res.setHeader(name, value);
    }
    return new StreamableFile(body, {
      type: file.contentType,
      disposition: attachmentDisposition(file.name),
      length: file.sizeBytes,
    });
  }
}
