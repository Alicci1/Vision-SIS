import { IncomingMessage } from 'node:http';
import {
  HttpStatus,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { accountActor, operatorActor } from '../actor';
import { ApiError, ErrorResponse } from '../http/error-response';
import { attachAccount, attachOperator, getContext } from '../tenancy/request-context';
import { AccountService } from './account.service';
import { isAllowedBeforeMfa } from './allow-before-mfa';
import { isMfaRequired } from './mfa-requirement';
import { readSessionToken } from './session-cookie';
import { SessionService } from './session.service';
import { attachSignedIn } from './signed-in';

const MFA_REQUIRED = new ErrorResponse({
  error: 'mfa_required',
  message: 'Multi-factor sign-in is required.',
});

/**
 * Lets a request through only with a live session cookie issued at this institution's address, for an active
 * account that is still an active member here, and whose sessions were not ended since this one's sign-in read the
 * account (a password change, endAllSessions, or being disabled, at any school: each moves the account's session
 * counter). Every refusal is the same 401. On success the rest of the request runs as the account: getContext gives
 * its id, and its changes are recorded under account:<id>.
 *
 * An operator's session, under a support grant, passes only while the grant is live (not revoked, not at its end by
 * the app's clock) and the account is still an operator, checked on every request; it always needs multi-factor
 * sign-in. Its request runs under the grant: getContext carries the grant's id, and changes are recorded under
 * operator:<id>.
 *
 * A session that must pass multi-factor sign-in (see isMfaRequired, read again on every request) and has not gets
 * 403 mfa_required, except on the routes marked AllowBeforeMfa: enrolment, verification and sign-out.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly accounts: AccountService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req: unknown = context.switchToHttp().getRequest();
    if (!(req instanceof IncomingMessage)) {
      throw new Error('AuthGuard runs on HTTP requests only');
    }
    const token = readSessionToken(req);
    if (token === null) {
      throw new UnauthorizedException();
    }
    // The context is still anonymous here, and holds the institution resolved from the request's address.
    const session = await this.sessions.findActive(getContext(req), token);
    if (session === null) {
      throw new UnauthorizedException();
    }
    // Sessions at other schools are invisible here, so ending them is decided on the account, which is global.
    const account = await this.accounts.findForSession(session.accountId, session.accountEpoch);
    if (account === null) {
      throw new UnauthorizedException();
    }
    const { standing } = session;
    const underSupportGrant = standing.kind === 'operator';
    // The grant lets in an operator account: once the account is no longer one, its sessions under grants end.
    if (underSupportGrant && !account.isOperator) {
      throw new UnauthorizedException();
    }
    const mfaRequired = isMfaRequired({
      rolesRequireMfa: session.rolesRequireMfa,
      accountEnrolled: account.mfaEnrolled,
      underSupportGrant,
    });
    const allowed = isAllowedBeforeMfa(this.reflector, context.getHandler());
    if (mfaRequired && !session.mfaVerified && !allowed) {
      throw new ApiError(HttpStatus.FORBIDDEN, MFA_REQUIRED);
    }
    const accountId = account.summary.id;
    if (standing.kind === 'operator') {
      attachOperator(req, accountId, standing.grant.id);
    } else {
      attachAccount(req, accountId);
    }
    attachSignedIn(req, {
      sessionId: session.id,
      account: account.summary,
      authMethod: session.authMethod,
      actor: underSupportGrant ? operatorActor(accountId) : accountActor(accountId),
      standing,
    });
    return true;
  }
}
