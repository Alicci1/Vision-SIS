import { Module } from '@nestjs/common';
import { AccountService } from './account.service';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { MembershipService } from './membership.service';
import { Argon2PasswordHasher, PasswordHasher } from './password-hasher';
import { SessionService } from './session.service';
import { SignInThrottleService } from './sign-in-throttle.service';
import { SignInService } from './sign-in.service';

/** Accounts, memberships, sessions and local sign-in. Other modules protect their routes with AuthGuard. */
@Module({
  controllers: [AuthController],
  providers: [
    AccountService,
    SignInThrottleService,
    MembershipService,
    SessionService,
    SignInService,
    AuthGuard,
    // Async: the dummy hash is made once, before the first request.
    {
      provide: PasswordHasher,
      useFactory: (): Promise<PasswordHasher> => Argon2PasswordHasher.create(),
    },
  ],
  // AuthGuard and what it needs, so a route in another module can use it.
  exports: [AuthGuard, SessionService, AccountService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class AuthModule {}
