import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AccountService } from './account.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { ClearLoginStateInterceptor } from './clear-login-state.interceptor';
import { MembershipService } from './membership.service';
import { MfaController } from './mfa.controller';
import { MfaService } from './mfa.service';
import { OidcController } from './oidc.controller';
import { OidcService } from './oidc.service';
import { Argon2PasswordHasher, PasswordHasher } from './password-hasher';
import { PasswordSessionGuard } from './password-session.guard';
import { SessionService } from './session.service';
import { SignInThrottleService } from './sign-in-throttle.service';
import { SignInService } from './sign-in.service';
import { TotpChecker } from './totp-checker';

/**
 * Accounts, memberships, sessions, local sign-in, single sign-on and multi-factor sign-in. Other modules protect their
 * routes with AuthGuard or RequirePermission (from AccessModule, which this module re-exports), and routes that change
 * the account itself also with PasswordSessionGuard.
 */
@Module({
  imports: [AccessModule],
  controllers: [AuthController, MfaController, OidcController],
  providers: [
    AccountService,
    SignInThrottleService,
    MembershipService,
    SessionService,
    SignInService,
    MfaService,
    OidcService,
    ClearLoginStateInterceptor,
    TotpChecker,
    AuthGuard,
    PasswordSessionGuard,
    // Async: the dummy hash is made once, before the first request.
    {
      provide: PasswordHasher,
      useFactory: (): Promise<PasswordHasher> => Argon2PasswordHasher.create(),
    },
  ],
  // The guards and what they need, so a route in another module can use them.
  exports: [AuthGuard, PasswordSessionGuard, SessionService, AccountService, AccessModule],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class AuthModule {}
