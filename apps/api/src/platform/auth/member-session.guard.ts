import { IncomingMessage } from 'node:http';
import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getSignedIn } from './signed-in';

export const MEMBER_SESSION_REQUIRED = new ErrorResponse({
  error: 'member_session_required',
  message: 'This needs a session of a member of this institution, not one under a support grant.',
});

/**
 * Lets a request through only for a member's session, never an operator's under a support grant. Runs after the
 * AuthGuard and any PermissionGuard: list it above RequirePermission, whose guards then run first. For what belongs to
 * the school alone, such as giving and revoking support grants. The operator's allow-list of keys already leaves out the
 * key those routes need; this guard keeps them the school's own even if that list ever changed.
 */
@Injectable()
export class MemberSessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req: unknown = context.switchToHttp().getRequest();
    if (!(req instanceof IncomingMessage)) {
      throw new Error('MemberSessionGuard runs on HTTP requests only');
    }
    if (getSignedIn(req).standing.kind !== 'member') {
      throw new ApiError(HttpStatus.FORBIDDEN, MEMBER_SESSION_REQUIRED);
    }
    return true;
  }
}
