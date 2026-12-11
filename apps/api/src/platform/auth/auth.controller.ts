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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access } from '../access/access.service';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getContext, getInstitution } from '../tenancy/request-context';
import { AllowBeforeMfa } from './allow-before-mfa';
import { AuthGuard } from './auth.guard';
import {
  MeAccountResponse,
  MeInstitutionResponse,
  MeResponse,
  MeSupportGrantResponse,
} from './me.response';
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
const MFA_NOT_PASSED = 'mfa_required: the session must pass multi-factor sign-in first.';

/** Local sign-in with email and password, sign-out, and who is signed in. */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly signInService: SignInService,
    private readonly sessions: SessionService,
    private readonly access: Access,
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
    const signedIn = await this.signInService.signIn(getContext(req), body.email, body.password);
    if (signedIn === null) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, SIGN_IN_FAILED);
    }
    setSessionCookie(res, signedIn.token);
    return new SignInResponse({ mfaRequired: signedIn.mfaRequired });
  }

  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  // Signing out must never wait for a second factor.
  @AllowBeforeMfa()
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
  @ApiForbiddenResponse({ type: ErrorResponse, description: MFA_NOT_PASSED })
  async me(@Req() req: IncomingMessage): Promise<MeResponse> {
    const { account, standing } = getSignedIn(req);
    const institution = getInstitution(req);
    return new MeResponse({
      account: new MeAccountResponse({ id: account.id, email: account.email }),
      institution: new MeInstitutionResponse({
        id: institution.id,
        slug: institution.slug,
        name: institution.name,
      }),
      permissions: await this.access.permissionsOf(getContext(req)),
      ...(standing.kind === 'operator'
        ? {
            supportGrant: new MeSupportGrantResponse({
              id: standing.grant.id,
              expiresAt: standing.grant.expiresAt.toISOString(),
            }),
          }
        : {}),
    });
  }
}
