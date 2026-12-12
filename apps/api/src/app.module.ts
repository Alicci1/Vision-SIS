import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Module,
  NotFoundException,
  type DynamicModule,
  type INestApplication,
} from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import type { AppConfig } from './config/config';
import { RolesModule } from './platform/access/roles.module';
import { WorkNamesModule } from './platform/background/work-names.module';
import { AuthModule } from './platform/auth/auth.module';
import { OidcSettings, OidcSettingsModule } from './platform/auth/oidc-settings';
import { ClockModule } from './platform/clock/clock.module';
import { CryptoModule } from './platform/crypto/crypto.module';
import { CustomFieldsModule } from './platform/custom-fields/custom-fields.module';
import { DbModule } from './platform/db/db.module';
import { EventsModule } from './platform/events/events.module';
import { FilesModule } from './platform/files/files.module';
import { ErrorFilter } from './platform/http/error.filter';
import { createValidationPipe } from './platform/http/validation.pipe';
import { JobsModule } from './platform/jobs/jobs.module';
import { OperatorModule } from './platform/operator/operator.module';
import { CampusModule } from './platform/tenancy/campus.module';
import { TenancyModule } from './platform/tenancy/tenancy.module';

/** Every route is served under this prefix. */
export const API_PREFIX = 'api/v1';
const API_ROOT = `/${API_PREFIX}`;
const CACHE_CONTROL = 'Cache-Control';
// Responses carry personal data: no browser or shared cache may keep a copy.
const NO_STORE = 'no-store';

/** The whole API for one configuration. main.ts builds it from the environment, tests from loadConfig. */
@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS root module is a class that only builds its dynamic module
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        DbModule.forRoot({ url: config.DATABASE_URL }),
        ClockModule,
        CryptoModule.forRoot({ masterKey: config.VISIONSIS_MASTER_KEY }),
        WorkNamesModule,
        EventsModule,
        JobsModule,
        TenancyModule.forRoot({ baseDomain: config.BASE_DOMAIN }),
        OidcSettingsModule.forRoot(new OidcSettings(config.OIDC_ALLOW_INSECURE_ISSUER)),
        AuthModule,
        RolesModule,
        CustomFieldsModule,
        CampusModule,
        OperatorModule,
        FilesModule.forRoot(config),
      ],
      providers: [
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_PIPE, useFactory: createValidationPipe },
      ],
    };
  }
}

/**
 * Nothing is served outside the API prefix, and Nest answers unknown paths in the error shape only under it.
 * So every other path is passed on as a not-found error, which the global error filter answers.
 */
function rejectOutsideApi(
  req: IncomingMessage,
  _res: ServerResponse,
  next: (error?: unknown) => void,
): void {
  const [path = ''] = (req.url ?? '').split('?');
  if (path === API_ROOT || path.startsWith(`${API_ROOT}/`)) {
    next();
    return;
  }
  next(new NotFoundException());
}

/**
 * Marks every response as not to be stored, errors included. Set before anything else runs, so a response that any
 * later step ends early, such as a refused body, carries it too.
 */
function noStore(_req: IncomingMessage, res: ServerResponse, next: () => void): void {
  res.setHeader(CACHE_CONTROL, NO_STORE);
  next();
}

/** Application settings that live outside the module tree. main.ts and the tests both apply them, before init. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix(API_PREFIX);
  app.use(noStore);
  app.use(rejectOutsideApi);
}
