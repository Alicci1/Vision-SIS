import { IncomingMessage } from 'node:http';
import { Controller, Get, Req } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response';
import { BrandingResponse } from './branding.response';
import { getInstitution } from './request-context';

/** Public: the sign-in page shows the institution's branding before anyone signs in. */
@Controller('branding')
export class BrandingController {
  @Get()
  @ApiOkResponse({ type: BrandingResponse })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'No active institution at this address.',
  })
  branding(@Req() req: IncomingMessage): BrandingResponse {
    const institution = getInstitution(req);
    return new BrandingResponse({
      name: institution.name,
      logoUrl: institution.branding.logoUrl,
      primaryColor: institution.branding.primaryColor,
      locale: institution.locale,
    });
  }
}
