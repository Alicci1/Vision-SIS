import { IncomingMessage } from 'node:http';
import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getContext } from '../tenancy/request-context';
import { AllowBeforeMfa } from './allow-before-mfa';
import { AuthGuard } from './auth.guard';
import { MfaEnrollResponse } from './mfa-enroll.response';
import { MfaVerifyRequest } from './mfa-verify.request';
import { MfaService } from './mfa.service';
import { PASSWORD_SESSION_REQUIRED, PasswordSessionGuard } from './password-session.guard';
import { getSignedIn } from './signed-in';

// One answer for every refused code: wrong, already used, no secret to check it against, or the email locked.
const MFA_FAILED = new ErrorResponse({
  error: 'mfa_failed',
  message: 'Multi-factor sign-in failed.',
});
const MFA_ALREADY_ENROLLED = new ErrorResponse({
  error: 'mfa_already_enrolled',
  message: 'Multi-factor sign-in is already set up for this account.',
});
const NOT_SIGNED_IN = 'No valid session for this address.';
// The second factor belongs to the account, at every school: a school's provider never changes it.
const PROVIDER_SESSION = `${PASSWORD_SESSION_REQUIRED.message} A session signed in through the school's provider is refused, before any code is read or counted.`;

/**
 * Multi-factor sign-in for the signed-in session: enrolment with a time-based one-time-code secret, and verification
 * of a code. Both are open to a session that has not passed yet, and only to one signed in with the account's
 * password (PasswordSessionGuard). Responses are never stored (Cache-Control: no-store on every response).
 */
@Controller('auth/mfa')
export class MfaController {
  constructor(private readonly mfa: MfaService) {}

  @Post('enroll')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, PasswordSessionGuard)
  @AllowBeforeMfa()
  @ApiOkResponse({
    type: MfaEnrollResponse,
    description: 'A new secret, replacing any pending one. Confirmed by the first code verified.',
  })
  @ApiUnauthorizedResponse({ type: ErrorResponse, description: NOT_SIGNED_IN })
  @ApiForbiddenResponse({ type: ErrorResponse, description: PROVIDER_SESSION })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'The account has already confirmed an enrolment, which this route never replaces.',
  })
  async enroll(@Req() req: IncomingMessage): Promise<MfaEnrollResponse> {
    const enrolment = await this.mfa.enroll(getSignedIn(req).account);
    if (enrolment === null) {
      throw new ApiError(HttpStatus.CONFLICT, MFA_ALREADY_ENROLLED);
    }
    return new MfaEnrollResponse(enrolment);
  }

  @Post('verify')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, PasswordSessionGuard)
  @AllowBeforeMfa()
  @ApiNoContentResponse({
    description: 'The code was accepted: this session has passed multi-factor sign-in.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'The code is not six digits.' })
  @ApiUnauthorizedResponse({
    type: ErrorResponse,
    description: `${NOT_SIGNED_IN} Or the code was refused: the same answer for every reason.`,
  })
  @ApiForbiddenResponse({ type: ErrorResponse, description: PROVIDER_SESSION })
  async verify(@Req() req: IncomingMessage, @Body() body: MfaVerifyRequest): Promise<void> {
    if (!(await this.mfa.verify(getContext(req), getSignedIn(req), body.code))) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, MFA_FAILED);
    }
  }
}
