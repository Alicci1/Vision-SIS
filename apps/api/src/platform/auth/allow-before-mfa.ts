import { SetMetadata, type CustomDecorator, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';

const ALLOW_BEFORE_MFA = 'visionsis:allow-before-mfa';

/** A route's handler method, as Nest gives it: what the mark is set on. */
export type RouteHandler = ReturnType<ExecutionContext['getHandler']>;

/**
 * Marks a signed-in route that a session may use before it passes a required multi-factor sign-in: enrolment,
 * verification and sign-out, and nothing else. The AuthGuard reads the mark from the route's handler, never from the
 * request's path.
 */
export function AllowBeforeMfa(): CustomDecorator {
  return SetMetadata(ALLOW_BEFORE_MFA, true);
}

/** True when the route's handler carries AllowBeforeMfa. */
export function isAllowedBeforeMfa(reflector: Reflector, handler: RouteHandler): boolean {
  return reflector.get<unknown>(ALLOW_BEFORE_MFA, handler) === true;
}
