import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock';
import { Crypto } from '../crypto/crypto.service';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { AccountService } from './account.service';
import { hasControlCharacter, normaliseEmail } from './email-key';
import { MembershipService } from './membership.service';
import { verifiedEmail } from './oidc-claims';
import { describeFailure } from './oidc-failure';
import {
  authorizationRequest,
  exchangeCode,
  usableIssuer,
  type AuthorizationRequest,
} from './oidc-client';
import {
  LOGIN_STATE_LIFETIME_MS,
  openLoginState,
  sealLoginState,
  type LoginState,
} from './oidc-login-state';
import { oidcRedirectUri } from './oidc-redirect-uri';
import { OidcSettings } from './oidc-settings';
import { SessionService } from './session.service';

/** Why a single sign-on step was refused. The controller gives each its own answer. */
export const OIDC_REFUSALS = [
  'state_invalid',
  'not_configured',
  'failed',
  'email_unverified',
  'no_access',
] as const;
export type OidcRefusal = (typeof OIDC_REFUSALS)[number];

interface Refused {
  readonly kind: 'refused';
  readonly reason: OidcRefusal;
}

/** The start of a sign-in: where to send the browser, and the sealed login state for its cookie. */
export type OidcStart =
  | { readonly kind: 'redirect'; readonly authorizationUrl: string; readonly loginState: string }
  | Refused;

/** The end of a sign-in: the new session's cookie token. */
export type OidcFinish = { readonly kind: 'signed_in'; readonly token: string } | Refused;

/** The provider's answer at the callback, and what the browser brought back with it. */
export interface OidcCallback {
  readonly ctx: RequestContext;
  /** The hostname the tenancy layer resolved the request's institution from. */
  readonly hostname: string;
  /** The sealed login state from the browser's cookie, or null when it sent none. */
  readonly sealedLoginState: string | null;
  /** The answer's query parameters. */
  readonly answer: URLSearchParams;
}

/** The school's enabled provider, as its row holds it. */
interface ProviderRow {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecretEnc: string;
}

function refused(reason: OidcRefusal): Refused {
  return { kind: 'refused', reason };
}

/**
 * Single sign-on through the school's own OpenID Connect provider: the authorization code flow with PKCE (S256), state
 * and nonce. The account is matched by the email the provider has verified, normalised as password sign-in does; a
 * person with no active account, or no active membership at this school, is refused and nothing is created. The
 * provider's discovery document and ID tokens must name the stored issuer exactly. A provider-authenticated session
 * counts as multi-factor verified at its school, and is recorded as an 'oidc' session, which may not change the account
 * itself (PasswordSessionGuard). No password or code is checked here, so the sign-in throttle is not used. Codes,
 * tokens, the client secret, state, nonce and verifier are never logged: a failure is logged by its school, its
 * error's class and its fixed code only.
 */
@Injectable()
export class OidcService {
  private readonly logger = new Logger(OidcService.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly crypto: Crypto,
    private readonly clock: Clock,
    private readonly settings: OidcSettings,
    private readonly accounts: AccountService,
    private readonly memberships: MembershipService,
    private readonly sessions: SessionService,
  ) {}

  /** Starts a sign-in at the context's school: the provider's authorization URL and the login state to keep. */
  async start(ctx: RequestContext, hostname: string): Promise<OidcStart> {
    const provider = await this.enabledProvider(ctx);
    if (provider === null) {
      return refused('not_configured');
    }
    const issuerUrl = this.issuerOf(ctx, provider);
    if (issuerUrl === null) {
      return refused('failed');
    }
    let request: AuthorizationRequest;
    try {
      request = await authorizationRequest(
        { issuer: provider.issuer, issuerUrl, clientId: provider.clientId },
        oidcRedirectUri(hostname),
        this.clock.now(),
      );
    } catch (error: unknown) {
      return this.failed(ctx, error);
    }
    const loginState = sealLoginState(this.crypto, {
      institutionId: ctx.institutionId,
      state: request.state,
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
      expiresAt: new Date(this.clock.now().getTime() + LOGIN_STATE_LIFETIME_MS),
    });
    return { kind: 'redirect', authorizationUrl: request.url.href, loginState };
  }

  /**
   * Finishes a sign-in: checks the login state, exchanges the code with the school's provider, matches the verified
   * email to an active member of this school, and starts a session that counts as multi-factor verified.
   */
  async finish(callback: OidcCallback): Promise<OidcFinish> {
    const { ctx } = callback;
    const loginState = this.checkedLoginState(callback);
    if (loginState === null) {
      return refused('state_invalid');
    }
    const provider = await this.enabledProvider(ctx);
    if (provider === null) {
      return refused('not_configured');
    }
    const issuerUrl = this.issuerOf(ctx, provider);
    if (issuerUrl === null) {
      return refused('failed');
    }
    // Outside any transaction: forReading reads the school's key in a transaction of its own. A secret that does not
    // decrypt for this school, such as one copied from another school's row, is a fault of the stored data: a 500.
    const clientSecret = (await this.crypto.forReading(ctx.institutionId)).decrypt(
      provider.clientSecretEnc,
    );
    const callbackUrl = new URL(oidcRedirectUri(callback.hostname));
    callbackUrl.search = callback.answer.toString();
    let claims: unknown;
    try {
      claims = await exchangeCode(
        { issuer: provider.issuer, issuerUrl, clientId: provider.clientId, clientSecret },
        callbackUrl,
        loginState,
        this.clock.now(),
      );
    } catch (error: unknown) {
      return this.failed(ctx, error);
    }
    const email = verifiedEmail(claims);
    return email === null ? refused('email_unverified') : this.signIn(ctx, email);
  }

  /**
   * The login state the browser brought back, if it is this school's, has not expired by the app's clock, and carries
   * the state the provider returned. Null otherwise.
   */
  private checkedLoginState(callback: OidcCallback): LoginState | null {
    const loginState =
      callback.sealedLoginState === null
        ? null
        : openLoginState(this.crypto, callback.sealedLoginState);
    const valid =
      loginState !== null &&
      loginState.institutionId === callback.ctx.institutionId &&
      this.clock.now() < loginState.expiresAt &&
      loginState.state === callback.answer.get('state');
    return valid ? loginState : null;
  }

  /**
   * Starts a session for the active account with the email, if it is an active member of the context's school. Never an
   * operator's session: a support grant lets an operator in with its own password and second factor only.
   */
  private async signIn(ctx: RequestContext, email: string): Promise<OidcFinish> {
    // No account can have one, and the database cannot hold a NUL.
    if (hasControlCharacter(email)) {
      return refused('no_access');
    }
    const account = await this.accounts.findActiveByEmail(normaliseEmail(email));
    if (account === null) {
      return refused('no_access');
    }
    const membership = await this.memberships.findActive(ctx, account.accountId);
    if (membership === null) {
      return refused('no_access');
    }
    const token = await this.sessions.start({
      institutionId: ctx.institutionId,
      accountId: account.accountId,
      // Read with the account just now: a change that ends its sessions after this read also ends this one.
      accountEpoch: account.sessionEpoch,
      // A provider-authenticated session counts as multi-factor verified (the plan, Task 8), and records that it is
      // one: the account-level routes refuse it (PasswordSessionGuard).
      authMethod: 'oidc',
      mfaVerified: true,
      standing: { kind: 'member', membershipId: membership.id },
    });
    return { kind: 'signed_in', token };
  }

  /** The context's school's one enabled provider that is not archived, or null. */
  private async enabledProvider(ctx: RequestContext): Promise<ProviderRow | null> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.oidc_provider')
        .select(['issuer', 'client_id', 'client_secret_enc'])
        .where('institution_id', '=', ctx.institutionId)
        .where('enabled', '=', true)
        .where('archived_at', 'is', null)
        .executeTakeFirst(),
    );
    return row === undefined
      ? null
      : { issuer: row.issuer, clientId: row.client_id, clientSecretEnc: row.client_secret_enc };
  }

  /** The provider's issuer if sign-in may use it, checked before any request is made. Logged when refused. */
  private issuerOf(ctx: RequestContext, provider: ProviderRow): URL | null {
    const issuer = usableIssuer(provider.issuer, this.settings.allowInsecureIssuer);
    if (issuer === null) {
      this.logger.warn(
        `Single sign-on refused at institution ${ctx.institutionId}: the provider issuer is not an https URL that may be used`,
      );
    }
    return issuer;
  }

  /** A provider or protocol failure: logged by its school, class and code alone, and answered as failed. */
  private failed(ctx: RequestContext, error: unknown): Refused {
    this.logger.warn(
      `Single sign-on failed at institution ${ctx.institutionId}: ${describeFailure(error)}`,
    );
    return refused('failed');
  }
}
