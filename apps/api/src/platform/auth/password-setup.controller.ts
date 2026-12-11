import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBadRequestResponse, ApiNoContentResponse } from '@nestjs/swagger';
import { ApiError, ErrorResponse } from '../http/error-response';
import { PASSWORD_POLICY_MESSAGES } from './password-policy';
import { PasswordSetupRequest } from './password-setup.request';
import { PasswordSetupService } from './password-setup.service';

// One answer for every token that does not work: unknown, malformed, used or expired.
const PASSWORD_SETUP_INVALID = new ErrorResponse({
  error: 'password_setup_invalid',
  message: 'This password setup link is not valid. Ask for a new one.',
});

/**
 * One-time password setup, from the link the operator command prints for a new school's administrator. Public: the
 * token is the credential. Not marked AllowBeforeMfa, as it needs no session at all and starts none.
 */
@Controller('auth/password-setup')
export class PasswordSetupController {
  constructor(private readonly setups: PasswordSetupService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({
    description:
      'The password is set, the token is used up, and every session the account had is ended. Sign in next.',
  })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description:
      'validation_failed: the body is not a token and a password. password_setup_invalid: the token does not work, the same answer for every reason. password_policy: the password breaks the policy; the token still works.',
  })
  async setUp(@Body() body: PasswordSetupRequest): Promise<void> {
    const outcome = await this.setups.setUp(body.token, body.password);
    switch (outcome.kind) {
      case 'done':
        return;
      case 'invalid':
        throw new ApiError(HttpStatus.BAD_REQUEST, PASSWORD_SETUP_INVALID);
      case 'refused':
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          new ErrorResponse({
            error: 'password_policy',
            message: 'The password does not follow the password policy.',
            fields: { password: PASSWORD_POLICY_MESSAGES[outcome.failure] },
          }),
        );
    }
  }
}
