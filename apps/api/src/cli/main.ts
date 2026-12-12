import { readConfig, readOperatorConfig } from '../config/config';
import { SystemClock } from '../platform/clock/clock';
import { runOperatorCli } from './operator-cli';
import { openOwnerConnection } from './owner-connection';

/** The command that starts the background worker rather than an operator command. */
const WORKER_COMMAND = 'worker';

/**
 * The entry of pnpm api, which builds the API with SWC and runs this file from apps/api/dist: the worker loads the app's
 * Nest modules, whose injection needs the decorator metadata that SWC emits and tsx (esbuild) does not. pnpm api worker
 * runs the background worker from the app's configuration, as the app role, until SIGTERM or SIGINT. Anything else is one
 * operator command from the process's arguments and environment (DATABASE_URL_MIGRATOR, BASE_DOMAIN,
 * VISIONSIS_MASTER_KEY), which exits with its code.
 */
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === WORKER_COMMAND) {
    // Loaded only here, so an operator command does not load the whole app.
    const { runWorkerProcess } = await import('../worker');
    await runWorkerProcess(readConfig());
    return;
  }
  process.exitCode = await runOperatorCli(argv, {
    output: {
      line: (text) => {
        process.stdout.write(`${text}\n`);
      },
      error: (text) => {
        process.stderr.write(`${text}\n`);
      },
    },
    connect: () =>
      openOwnerConnection(readOperatorConfig(), new SystemClock(), (error) => {
        process.stderr.write(`A database connection failed: ${error.message}\n`);
      }),
  });
}

await main();
