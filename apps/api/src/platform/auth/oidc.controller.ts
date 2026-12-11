import { IncomingMessage, ServerResponse } from 'node:http';
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Query,
  Req,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiFoundResponse,
  ApiNotFoundResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getContext } from '../tenancy/request-context';
import { getRequestHost } from '../tenancy/request-host';
import { ClearLoginStateInterceptor } from './clear-login-state.interceptor';
import { OidcCallbackRequest } from './oidc-callback.request';
import { readLoginStateCookie, setLoginStateCookie } from './oidc-login-state';
import { OIDC_CALLBACK_ROUTE, OIDC_ROUTE } from './oidc-redirect-uri';
import { OidcService, type OidcRefusal } from './oidc.service';
import { setSessionCookie } from './session-cookie';

const LOCATION = 'Location';
// Where a person lands once signed in: the web app's home, never an address taken from the request.
const SIGNED_IN_LOCATION = '/';

const STATE_INVALID = new ErrorResponse({
  error: 'oidc_state_invalid',
  message: 'The single sign-on attempt is not valid. Start again.',
});
const NOT_CONFIGURED = new ErrorResponse({
  error: 'oidc_not_configured',
  message: 'Single sign-on is not set up for this institution.',
});
// One fixed answer for every provider or protocol failure: its detail is never sent or logged.
const FAILED = new ErrorResponse({ error: 'oidc_failed', message: 'Single sign-on failed.' });
const EMAIL_UNVERIFIED = new ErrorResponse({
  error: 'oidc_email_unverified',
  message: 'The identity provider did not confirm an email address.',
});
// The same answer for no account, a disabled account and no active membership here.
const NO_ACCESS = new ErrorResponse({
  error: 'oidc_no_access',
  message: 'No account with access to this institution matches this sign-in.',
});

/** The answer to a refused step. */
function refusal(reason: OidcRefusal): ApiError {
  switch (reason) {
    case 'state_invalid':
      return new ApiError(HttpStatus.BAD_REQUEST, STATE_INVALID);
    case 'not_configured':
      return new ApiError(HttpStatus.NOT_FOUND, NOT_CONFIGURED);
    case 'failed':
      return new ApiError(HttpStatus.UNAUTHORIZED, FAILED);
    case 'email_unverified':
      return new ApiError(HttpStatus.FORBIDDEN, EMAIL_UNVERIFIED);
    case 'no_access':
      return new ApiError(HttpStatus.FORBIDDEN, NO_ACCESS);
  }
}

/**
 * Single sign-on with the institution's own OpenID Connect provider. Both routes are public: they are how a session
 * begins. Responses are never stored (Cache-Control: no-store on every response).
 */
@Controller(OIDC_ROUTE)
export class OidcController {
  constructor(private readonly oidc: OidcService) {}

  @Get('start')
  @HttpCode(HttpStatus.FOUND)
  @ApiFoundResponse({
    description:
      "To the provider's authorization endpoint, with state, nonce and PKCE. Sets the __Host-vsoidc login-state cookie for ten minutes.",
  })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_CONFIGURED.message })
  @ApiUnauthorizedResponse({
    type: ErrorResponse,
    description: 'The provider could not be reached or used.',
  })
  async start(
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const started = await this.oidc.start(getContext(req), getRequestHost(req));
    if (started.kind === 'refused') {
      throw refusal(started.reason);
    }
    setLoginStateCookie(res, started.loginState);
    res.setHeader(LOCATION, started.authorizationUrl);
  }

  @Get(OIDC_CALLBACK_ROUTE)
  @HttpCode(HttpStatus.FOUND)
  // Every answer, a refusal by the validation pipe included, clears the login state.
  @UseInterceptors(ClearLoginStateInterceptor)
  @ApiFoundResponse({
    description:
      'Signed in: to /, with the __Host-vsid session cookie. Every answer clears the __Host-vsoidc cookie.',
  })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: 'The login state is missing, expired, of another school or for another state.',
  })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_CONFIGURED.message })
  @ApiUnauthorizedResponse({
    type: ErrorResponse,
    description: "The provider's answer failed a check, or the provider could not be reached.",
  })
  @ApiForbiddenResponse({
    type: ErrorResponse,
    description: 'The provider did not confirm the email, or no member here has it.',
  })
  async callback(
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: OidcCallbackRequest,
  ): Promise<void> {
    const finished = await this.oidc.finish({
      ctx: getContext(req),
      hostname: getRequestHost(req),
      sealedLoginState: readLoginStateCookie(req),
      answer: query.parameters(),
    });
    if (finished.kind === 'refused') {
      throw refusal(finished.reason);
    }
    setSessionCookie(res, finished.token);
    res.setHeader(LOCATION, SIGNED_IN_LOCATION);
  }
}
