import { Module, type DynamicModule } from '@nestjs/common';

/** How single sign-on may reach identity providers, from the configuration. */
export class OidcSettings {
  constructor(
    /**
     * A provider whose issuer is plain http:// may be used (OIDC_ALLOW_INSECURE_ISSUER). Only tests turn it on, for
     * the local mock provider; the configuration refuses it outside test and development.
     */
    readonly allowInsecureIssuer: boolean,
  ) {}
}

/** The single sign-on settings for the whole app, from the configuration. */
@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only builds its dynamic module
export class OidcSettingsModule {
  static forRoot(settings: OidcSettings): DynamicModule {
    return {
      module: OidcSettingsModule,
      global: true,
      providers: [{ provide: OidcSettings, useValue: settings }],
      exports: [OidcSettings],
    };
  }
}
