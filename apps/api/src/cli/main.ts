import { readOperatorConfig } from '../config/config';
import { SystemClock } from '../platform/clock/clock';
import { runOperatorCli } from './operator-cli';
import { openOwnerConnection } from './owner-connection';

/**
 * The entry of pnpm api: runs one operator command from the process's arguments and environment (DATABASE_URL_MIGRATOR,
 * BASE_DOMAIN, VISIONSIS_MASTER_KEY), and exits with its code.
 */
async function main(): Promise<void> {
  process.exitCode = await runOperatorCli(process.argv.slice(2), {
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
