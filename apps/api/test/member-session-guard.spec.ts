// MemberSessionGuard: the second lock on what belongs to a school alone, such as its support grants. An operator under
// a grant is refused there first by its allow-list of keys (no platform.institution.manage); the guard refuses its
// session even if that list ever grew to hold the key. Through the routes it can no longer be reached, so it is
// tested here on its own.
import { randomUUID } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { HttpStatus } from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { describe, expect, it } from 'vitest';
import { accountActor, operatorActor } from '../src/platform/actor';
import { MemberSessionGuard } from '../src/platform/auth/member-session.guard';
import type { SessionStanding } from '../src/platform/auth/session-standing';
import { attachSignedIn } from '../src/platform/auth/signed-in';
import { ApiError } from '../src/platform/http/error-response';
import {
  parseAccountId,
  parseMembershipId,
  parseSessionId,
  parseSupportGrantId,
} from '../src/platform/ids';

/** A request signed in with the standing, as the AuthGuard leaves it. */
function signedInRequest(standing: SessionStanding): IncomingMessage {
  const req = new IncomingMessage(new Socket());
  const accountId = parseAccountId(randomUUID());
  attachSignedIn(req, {
    sessionId: parseSessionId(randomUUID()),
    account: { id: accountId, email: 'someone@example.test' },
    authMethod: 'password',
    actor: standing.kind === 'operator' ? operatorActor(accountId) : accountActor(accountId),
    standing,
  });
  return req;
}

function check(req: IncomingMessage): boolean {
  return new MemberSessionGuard().canActivate(new ExecutionContextHost([req]));
}

describe('MemberSessionGuard', () => {
  it("lets a member's session through", () => {
    const req = signedInRequest({ kind: 'member', membershipId: parseMembershipId(randomUUID()) });
    expect(check(req)).toBe(true);
  });

  it("refuses an operator's session under a grant with 403 member_session_required", () => {
    const req = signedInRequest({
      kind: 'operator',
      grant: { id: parseSupportGrantId(randomUUID()), expiresAt: new Date() },
    });
    let refusal: unknown;
    try {
      check(req);
    } catch (error: unknown) {
      refusal = error;
    }
    if (!(refusal instanceof ApiError)) {
      throw new Error('Expected the guard to refuse with an ApiError');
    }
    expect(refusal.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(refusal.body.error).toBe('member_session_required');
  });
});
