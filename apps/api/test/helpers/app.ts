import { Server } from 'node:http';
import { inspect } from 'node:util';
import type { Abstract, INestApplication, LoggerService, LogLevel, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule, configureApp } from '../../src/app.module';
import { loadConfig, type AppConfig, type EnvSource } from '../../src/config/config';
import { ApiHttpAdapter } from '../../src/platform/http/api-http-adapter';
import { randomMasterKeyText } from './master-key';
import type { TestDb } from './db';

const TEST_BASE_DOMAIN = 'test.local';
const LOCALHOST = '127.0.0.1';

export interface LogEntry {
  readonly level: LogLevel;
  readonly text: string;
}

/** Keeps what the app logs instead of printing it, so test output stays clean and tests can read it. */
export class CollectingLogger implements LoggerService {
  readonly entries: LogEntry[] = [];

  log(message: unknown, ...rest: unknown[]): void {
    this.add('log', message, rest);
  }

  error(message: unknown, ...rest: unknown[]): void {
    this.add('error', message, rest);
  }

  warn(message: unknown, ...rest: unknown[]): void {
    this.add('warn', message, rest);
  }

  debug(message: unknown, ...rest: unknown[]): void {
    this.add('debug', message, rest);
  }

  verbose(message: unknown, ...rest: unknown[]): void {
    this.add('verbose', message, rest);
  }

  fatal(message: unknown, ...rest: unknown[]): void {
    this.add('fatal', message, rest);
  }

  /** Everything logged at the given level, one entry per line. */
  textAt(level: LogLevel): string {
    return this.entries
      .filter((entry) => entry.level === level)
      .map((entry) => entry.text)
      .join('\n');
  }

  /** Everything logged at any level. */
  allText(): string {
    return this.entries.map((entry) => entry.text).join('\n');
  }

  private add(level: LogLevel, message: unknown, rest: unknown[]): void {
    const parts = [message, ...rest].map((part) =>
      typeof part === 'string' ? part : inspect(part),
    );
    this.entries.push({ level, text: parts.join(' ') });
  }
}

/**
 * The API configuration for a test database: the app role for requests, the base domain test.local, and a new random
 * master key. Variables given in extra are added, for a test that needs a setting such as OIDC_ALLOW_INSECURE_ISSUER.
 */
export function testConfig(db: Pick<TestDb, 'url' | 'adminUrl'>, extra: EnvSource = {}): AppConfig {
  return loadConfig({
    DATABASE_URL: db.url,
    DATABASE_URL_MIGRATOR: db.adminUrl,
    BASE_DOMAIN: TEST_BASE_DOMAIN,
    VISIONSIS_MASTER_KEY: randomMasterKeyText(),
    ...extra,
  });
}

/** One provider of the app replaced by a test value, for example the clock. */
export interface ProviderOverride {
  readonly provide: Abstract<unknown>;
  readonly useValue: unknown;
}

/** Replaces the provider registered under the given class with a value of the same type. */
export function overrideProvider<T>(provide: Abstract<T>, useValue: T): ProviderOverride {
  return { provide, useValue };
}

export interface TestAppOptions {
  readonly config: AppConfig;
  /** Controllers that exist only for a test, mounted beside the real ones. */
  readonly controllers?: Type<unknown>[];
  /** Modules that exist only for a test, for test controllers that need the app's providers, such as AuthGuard. */
  readonly imports?: Type<unknown>[];
  /** Providers replaced for this app only. Everything else is built as main.ts builds it. */
  readonly overrides?: readonly ProviderOverride[];
}

export interface TestApp {
  /** The HTTP server, for supertest. Requests set only the Host header. */
  readonly server: Server;
  readonly logger: CollectingLogger;
  /** The app's own instance of a provider, for a test that calls a service directly. */
  get<T>(type: Type<T>): T;
  close(): Promise<void>;
}

function isHttpServer(value: unknown): value is Server {
  return value instanceof Server;
}

/** Builds the API the way main.ts does and starts it on a free local port. */
export async function startTestApp(options: TestAppOptions): Promise<TestApp> {
  const logger = new CollectingLogger();
  let builder = Test.createTestingModule({
    imports: [AppModule.forRoot(options.config), ...(options.imports ?? [])],
    controllers: options.controllers ?? [],
  });
  for (const { provide, useValue } of options.overrides ?? []) {
    builder = builder.overrideProvider(provide).useValue(useValue);
  }
  const moduleRef = await builder.setLogger(logger).compile();
  const app: INestApplication = moduleRef.createNestApplication(ApiHttpAdapter.create());
  app.useLogger(logger);
  configureApp(app);
  // Listening, not only initialised, so raw-socket tests can reach the same server supertest uses.
  await app.listen(0, LOCALHOST);
  const server: unknown = app.getHttpServer();
  if (!isHttpServer(server)) {
    await app.close();
    throw new Error('Expected the API to run on a Node HTTP server');
  }
  return {
    server,
    logger,
    get: <T>(type: Type<T>): T => app.get(type),
    close: async (): Promise<void> => {
      await app.close();
    },
  };
}

/** A response body, typed as unknown until a test checks it. */
export function bodyOf(response: { readonly body: unknown }): unknown {
  return response.body;
}
