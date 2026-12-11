import { runOperatorCli } from '../../src/cli/operator-cli';
import { openOwnerConnection } from '../../src/cli/owner-connection';
import type { OperatorConfig } from '../../src/config/config';
import type { MasterKey } from '../../src/platform/crypto/master-key';
import type { InstitutionKeyMaker } from '../../src/platform/operator/command-context';
import type { AuthFixture } from './auth';
import { failOnPoolError } from './db';

const TEST_BASE_DOMAIN = 'test.local';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** What one run of the operator command line printed, and how it exited. */
export interface CliRun {
  readonly exitCode: number;
  /** Lines written to standard output. */
  readonly out: readonly string[];
  /** Lines written to standard error. */
  readonly err: readonly string[];
}

/** Changes to the owner connection a run uses, such as another master key or a key maker that fails. */
export interface CliRunOptions {
  /** The data keys the run uses, made from the ones the connection opened with. */
  readonly keys?: (opened: InstitutionKeyMaker) => InstitutionKeyMaker;
  /** The run's master key, when it is not the API's own. */
  readonly masterKey?: MasterKey;
}

/** A school the create-institution command makes. Defaults fill what is absent. */
export interface NewSchoolArgs {
  readonly slug: string;
  readonly adminEmail: string;
  readonly name?: string;
  readonly timeZone?: string;
}

/**
 * The configuration the operator command line reads, for the fixture's database: the superuser URL, which the command
 * connects with as the table owner, and the API's own master key unless another is given, so the API can use the keys
 * the command makes.
 */
export function ownerConfig(fx: AuthFixture, masterKey?: MasterKey): OperatorConfig {
  return {
    DATABASE_URL_MIGRATOR: fx.testDb.adminUrl,
    BASE_DOMAIN: TEST_BASE_DOMAIN,
    VISIONSIS_MASTER_KEY: masterKey ?? fx.config.VISIONSIS_MASTER_KEY,
  };
}

/** Runs the operator command line in this process against the fixture's database, on the fixture's clock. */
export async function runCli(
  fx: AuthFixture,
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await runOperatorCli(argv, {
    output: {
      line: (text) => {
        out.push(text);
      },
      error: (text) => {
        err.push(text);
      },
    },
    connect: () => {
      const connection = openOwnerConnection(
        ownerConfig(fx, options.masterKey),
        fx.clock,
        failOnPoolError,
      );
      return options.keys === undefined
        ? connection
        : { ...connection, keys: options.keys(connection.keys) };
    },
  });
  return { exitCode, out, err };
}

/** The arguments of operator:create-institution for the school. */
export function createInstitutionArgs(school: NewSchoolArgs): string[] {
  return [
    'operator:create-institution',
    '--slug',
    school.slug,
    '--name',
    school.name ?? `Invented ${school.slug} College`,
    '--time-zone',
    school.timeZone ?? 'America/Los_Angeles',
    '--admin-email',
    school.adminEmail,
  ];
}

/** Runs operator:create-institution for the school. */
export async function createSchool(
  fx: AuthFixture,
  school: NewSchoolArgs,
  options: CliRunOptions = {},
): Promise<CliRun> {
  return runCli(fx, createInstitutionArgs(school), options);
}

/** Runs operator:issue-password-link for the account with the email, at the school with the slug. */
export async function issuePasswordLink(
  fx: AuthFixture,
  slug: string,
  email: string,
): Promise<CliRun> {
  return runCli(fx, ['operator:issue-password-link', '--slug', slug, '--email', email]);
}

/** The links the run printed for the host's password setup page. */
export function setupLinksOf(run: CliRun, host: string): string[] {
  const prefix = `https://${host}/set-password#token=`;
  return run.out.filter((line) => line.startsWith(prefix));
}

/** The token of the one password setup link the run printed for the host. Throws unless there is exactly one. */
export function setupTokenOf(run: CliRun, host: string): string {
  const [link, ...others] = setupLinksOf(run, host);
  const token = link?.split('#token=')[1];
  if (token === undefined || others.length > 0 || !TOKEN_PATTERN.test(token)) {
    throw new Error(`Expected one password setup link for ${host}`);
  }
  return token;
}
