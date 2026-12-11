import { IncomingMessage, ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getContext, getInstitution } from '../tenancy/request-context';
import { AuthGuard } from './auth.guard';
import { MeAccountResponse, MeInstitutionResponse, MeResponse } from './me.response';
import { clearSessionCookie, setSessionCookie } from './session-cookie';
import { SessionService } from './session.service';
import { SignInRequest } from './sign-in.request';
import { SignInResponse } from './sign-in.response';
import { SignInService } from './sign-in.service';
import { getSignedIn } from './signed-in';

// One answer for every refused sign-in, so a response never tells which emails have accounts, which accounts
// belong to this institution, or which are locked.
const SIGN_IN_FAILED = new ErrorResponse({ error: 'sign_in_failed', message: 'Sign-in failed.' });
const NOT_SIGNED_IN = 'No valid session for this address.';

/** Local sign-in with email and password, sign-out, and who is signed in. */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly signInService: SignInService,
    private readonly sessions: SessionService,
  ) {}

  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: SignInResponse,
    description: 'Signed in. Sets the __Host-vsid session cookie.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'The request body is not valid.' })
  @ApiUnauthorizedResponse({
    type: ErrorResponse,
    description: 'Refused: the same answer for every reason.',
  })
  async signIn(
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
    @Body() body: SignInRequest,
  ): Promise<SignInResponse> {
    const token = await this.signInService.signIn(getContext(req), body.email, body.password);
    if (token === null) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, SIGN_IN_FAILED);
    }
    setSessionCookie(res, token);
    // No account is required to pass multi-factor sign-in until that is built.
    return new SignInResponse({ mfaRequired: false });
  }

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  @ApiNoContentResponse({ description: 'Signed out. Clears the __Host-vsid session cookie.' })
  @ApiUnauthorizedResponse({ type: ErrorResponse, description: NOT_SIGNED_IN })
  async signOut(
    @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.sessions.revoke(getContext(req), getSignedIn(req).sessionId);
    clearSessionCookie(res);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiOkResponse({ type: MeResponse })
  @ApiUnauthorizedResponse({ type: ErrorResponse, description: NOT_SIGNED_IN })
  me(@Req() req: IncomingMessage): MeResponse {
    const { account } = getSignedIn(req);
    const institution = getInstitution(req);
    return new MeResponse({
      account: new MeAccountResponse({ id: account.id, email: account.email }),
      institution: new MeInstitutionResponse({
        id: institution.id,
        slug: institution.slug,
        name: institution.name,
      }),
      // Permissions come with roles.
      permissions: [],
    });
  }
}
