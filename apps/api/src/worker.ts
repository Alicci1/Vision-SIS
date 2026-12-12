import { Logger, type INestApplicationContext, type LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import type { AppConfig } from './config/config';
import {
  deleteStaleSignInThrottle,
  SIGN_IN_THROTTLE_CLEANUP_EVERY_MS,
} from './platform/auth/sign-in-throttle-cleanup';
import { Schedule } from './platform/background/schedule';
import { Clock } from './platform/clock/clock';
import { SystemDb } from './platform/db/system-db';
import { Dispatcher } from './platform/events/dispatcher';
import { JobRunner } from './platform/jobs/job-runner';
import { runWorkerLoop, type WorkerLoop } from './worker-loop';

const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/** How a worker is built. */
export interface WorkerOptions {
  /** Where the worker and the app's modules log. Nest's console logger when absent. */
  readonly logger?: LoggerService;
}

/** The worker process: the app's modules without HTTP, and the loop that runs their background work. */
export interface Worker {
  /** The app's modules, as the API has them, so their handlers and jobs are registered. */
  readonly app: INestApplicationContext;
  /** Runs the loop until the signal aborts. The handler or job in hand is finished first. */
  run(signal: AbortSignal): Promise<void>;
  /** Closes the app, and with it the connection pool. */
  close(): Promise<void>;
}

/**
 * Builds the worker over the app's modules, connected as the app role (DATABASE_URL), never as a table owner. Every
 * module that subscribes handlers or registers jobs at start-up does so here as in the API. Its upkeep: clearing stale
 * sign-in counters when it starts, then every hour by the app's clock.
 */
export async function createWorker(
  config: AppConfig,
  options: WorkerOptions = {},
): Promise<Worker> {
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config));
  if (options.logger !== undefined) {
    app.useLogger(options.logger);
  }
  const systemDb = app.get(SystemDb);
  const loop: WorkerLoop = {
    dispatcher: app.get(Dispatcher),
    jobRunner: app.get(JobRunner),
    logger: options.logger ?? new Logger('Worker'),
    upkeep: {
      schedule: new Schedule(app.get(Clock)),
      steps: [
        {
          name: 'sign-in-throttle-cleanup',
          everyMs: SIGN_IN_THROTTLE_CLEANUP_EVERY_MS,
          run: () => deleteStaleSignInThrottle(systemDb),
        },
      ],
    },
  };
  return {
    app,
    run: (signal) => runWorkerLoop(loop, signal),
    close: () => app.close(),
  };
}

/**
 * pnpm api worker (development, which builds first) and apps/api's worker script (production, node on the build): runs
 * the worker until SIGTERM or SIGINT, which let the handler in hand finish, then closes the app and returns. In
 * production the script's command is the process itself (a container's command, say), not npm or pnpm run: through
 * npm run, a SIGTERM ended the worker at once, with no drain.
 */
export async function runWorkerProcess(config: AppConfig): Promise<void> {
  const worker = await createWorker(config);
  const stop = new AbortController();
  const onStop = (): void => {
    stop.abort();
  };
  for (const name of STOP_SIGNALS) {
    process.once(name, onStop);
  }
  try {
    await worker.run(stop.signal);
  } finally {
    for (const name of STOP_SIGNALS) {
      process.off(name, onStop);
    }
    await worker.close();
  }
}
