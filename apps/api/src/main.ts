import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule, configureApp } from './app.module';
import { readConfig } from './config/config';
import { ApiHttpAdapter } from './platform/http/api-http-adapter';

/** Starts the API from the process environment. */
async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await NestFactory.create(AppModule.forRoot(config), ApiHttpAdapter.create());
  configureApp(app);
  // Closes the connection pool when the process is asked to stop.
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  new Logger('Bootstrap').log(`Listening on port ${String(config.PORT)}`);
}

await bootstrap();
