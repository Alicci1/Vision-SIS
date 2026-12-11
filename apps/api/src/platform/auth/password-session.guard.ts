import { IncomingMessage } from 'node:http';
import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getSignedIn } from './signed-in';

export const PASSWORD_SESSION_REQUIRED = new ErrorResponse({
  error: 'password_session_required',
  message: "This needs a session signed in with the account's password.",
});

/**
 * Lets a request through only for a session signed in with the account's own password. Runs after the AuthGuard
 * (list it second), and before the request's body is read, so a refused request changes and counts nothing.
 *
 * The rule: an account is global, but a school's provider vouches for a person at that school only. So a change or a
 * privilege that belongs to the account, and so reaches every school (its second factor, its password, the operator
 * flag), is never granted to a session that a school's provider signed in. Every such route carries this guard.
 */
@Injectable()
export class PasswordSessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req: unknown = context.switchToHttp().getRequest();
    if (!(req instanceof IncomingMessage)) {
      throw new Error('PasswordSessionGuard runs on HTTP requests only');
    }
    if (getSignedIn(req).authMethod !== 'password') {
      throw new ApiError(HttpStatus.FORBIDDEN, PASSWORD_SESSION_REQUIRED);
    }
    return true;
  }
}
