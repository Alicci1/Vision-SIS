import { IncomingMessage } from 'node:http';
import {
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { attachAccount, getContext } from '../tenancy/request-context';
import { AccountService } from './account.service';
import { readSessionToken } from './session-cookie';
import { SessionService } from './session.service';
import { attachSignedIn } from './signed-in';

/**
 * Lets a request through only with a live session cookie issued at this institution's address, for an active
 * account that is still an active member here, and whose sessions were not ended since this one's sign-in read the
 * account (a password change, endAllSessions, or being disabled, at any school: each moves the account's session
 * counter). Every refusal is the same 401. On success the rest of the request runs as the account: getContext gives
 * its id, and its changes are recorded under account:<id>.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly accounts: AccountService,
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
    attachAccount(req, account.id);
    attachSignedIn(req, { sessionId: session.id, account });
    return true;
  }
}
