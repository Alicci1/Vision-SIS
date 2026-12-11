import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable, NotFoundException, type NestMiddleware } from '@nestjs/common';
import { InstitutionResolver } from './institution-resolver';
import { attachInstitution } from './request-context';
import { attachRequestHost } from './request-host';

/** The Host header when the request has exactly one. RFC 9112 section 3.2 refuses a request with several. */
function singleHostHeader(req: IncomingMessage): string | undefined {
  // headersDistinct keeps every Host line; headers keeps only the first. A proxy that reads the last one
  // would then disagree with the API about which institution the request is for.
  const hosts = req.headersDistinct['host'];
  return hosts?.length === 1 ? hosts[0] : undefined;
}

/**
 * Runs on every request under the API prefix, after the body is parsed and before any guard, pipe or
 * handler. It resolves the institution from the Host header alone, or answers 404. Forwarded host headers
 * are never read, and there is no default institution.
 */
@Injectable()
export class TenancyMiddleware implements NestMiddleware<IncomingMessage, ServerResponse> {
  constructor(private readonly resolver: InstitutionResolver) {}

  async use(req: IncomingMessage, _res: ServerResponse, next: () => void): Promise<void> {
    const resolved = await this.resolver.resolve(singleHostHeader(req));
    if (resolved === null) {
      // The same response as for an unknown route, so it never tells which institutions exist.
      throw new NotFoundException();
    }
    attachInstitution(req, resolved.institution);
    attachRequestHost(req, resolved.hostname);
    next();
  }
}
