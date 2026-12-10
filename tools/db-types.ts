import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startMigratedDb } from '../apps/api/test/helpers/db';

const run = promisify(execFile);

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODEGEN_BIN = path.join(ROOT_DIR, 'node_modules/kysely-codegen/dist/cli/bin.js');
const OUT_FILE = path.join(ROOT_DIR, 'apps/api/src/platform/db/generated/db.ts');
const CHECK_FLAG = '--check';

/** Generates Kysely row types from the real migrated schema, or verifies the committed file is current. */
async function main(): Promise<void> {
  const check = process.argv.includes(CHECK_FLAG);
  const db = await startMigratedDb();
  try {
    const args = [
      CODEGEN_BIN,
      '--dialect',
      'postgres',
      '--url',
      db.adminUrl,
      '--default-schema',
      'public',
      '--out-file',
      OUT_FILE,
      '--log-level',
      'error',
    ];
    if (check) {
      args.push('--verify');
    }
    await run(process.execPath, args, { cwd: ROOT_DIR });
    process.stdout.write(check ? 'Database types are up to date.\n' : `Wrote ${OUT_FILE}\n`);
  } finally {
    await db.stop();
  }
}

await main();
