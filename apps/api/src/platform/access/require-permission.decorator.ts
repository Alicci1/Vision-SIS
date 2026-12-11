import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { ErrorResponse } from '../http/error-response';
import { PermissionGuard, REQUIRED_PERMISSION } from './permission.guard';
import type { PermissionKey } from './permissions';

/**
 * Lets a route through only for a signed-in caller who holds the key institution-wide, and answers 403 forbidden to
 * anyone else who is signed in. Brings the AuthGuard with it, listed first: the route needs nothing more. A route that
 * checks a narrower scope (a campus, a program) calls Access.can itself.
 */
export function RequirePermission(key: PermissionKey): ReturnType<typeof applyDecorators> {
  return applyDecorators(
    SetMetadata(REQUIRED_PERMISSION, key),
    UseGuards(AuthGuard, PermissionGuard),
    ApiUnauthorizedResponse({
      type: ErrorResponse,
      description: 'No valid session for this address.',
    }),
    ApiForbiddenResponse({
      type: ErrorResponse,
      description: `forbidden: the caller does not hold ${key} institution-wide. Or mfa_required: the session must pass multi-factor sign-in first.`,
    }),
  );
}
