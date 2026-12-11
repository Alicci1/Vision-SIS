import { ServerResponse } from 'node:http';
import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { clearLoginStateCookie } from './oidc-login-state';

// A guard rather than instanceof in place, which would type the response's request as any.
function isServerResponse(value: unknown): value is ServerResponse {
  return value instanceof ServerResponse;
}

/**
 * Clears the login-state cookie on every answer of the route it is on, whatever the answer. Interceptors run before
 * the validation pipe, so a request the pipe refuses clears it too, and the browser drops the login state as soon as
 * it has brought it back once.
 */
@Injectable()
export class ClearLoginStateInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res: unknown = context.switchToHttp().getResponse();
    if (!isServerResponse(res)) {
      throw new Error('ClearLoginStateInterceptor runs on HTTP responses only');
    }
    clearLoginStateCookie(res);
    return next.handle();
  }
}
