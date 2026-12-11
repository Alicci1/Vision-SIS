import { IncomingMessage } from 'node:http';
import { HttpStatus, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError, ErrorResponse } from '../http/error-response';
import { getContext } from '../tenancy/request-context';
import { Access } from './access.service';
import { isPermissionKey } from './permissions';

/** Where RequirePermission records the key its route needs. */
export const REQUIRED_PERMISSION = 'visionsis:required-permission';

/** The answer to a signed-in caller who lacks the key a route needs. */
export const FORBIDDEN = new ErrorResponse({
  error: 'forbidden',
  message: 'You do not have permission to do this.',
});

/**
 * Lets a request through only when its signed-in account holds, institution-wide, the key RequirePermission named on
 * the route (or its controller). Runs after the AuthGuard, which RequirePermission lists first, so a caller who is not
 * signed in gets 401 and a session that must still pass MFA gets 403 mfa_required before any permission is read. Runs
 * before the request's body and parameters are validated, so a caller without the key learns nothing from them.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly access: Access,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: unknown = context.switchToHttp().getRequest();
    if (!(req instanceof IncomingMessage)) {
      throw new Error('PermissionGuard runs on HTTP requests only');
    }
    const key = this.reflector.getAllAndOverride<unknown>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!isPermissionKey(key)) {
      throw new Error('PermissionGuard runs only on routes marked with RequirePermission');
    }
    if (!(await this.access.can(getContext(req), key))) {
      throw new ApiError(HttpStatus.FORBIDDEN, FORBIDDEN);
    }
    return true;
  }
}
