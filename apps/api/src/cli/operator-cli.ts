import {
  EXIT_CODES,
  messageOf,
  type CommandOutput,
  type ExitCode,
} from '../platform/operator/command-context';
import { createInstitution } from '../platform/operator/create-institution.command';
import { printGlobalAudit } from '../platform/operator/global-audit.command';
import { issuePasswordLink } from '../platform/operator/issue-password-link.command';
import { resetMfa } from '../platform/operator/reset-mfa.command';
import { parseOperatorArguments, USAGE, type OperatorCommand } from './operator-arguments';
import type { OwnerConnection } from './owner-connection';

/** What the command line runs with: where it prints, and how it opens the table owner's connection. */
export interface OperatorCliDependencies {
  readonly output: CommandOutput;
  /** Called only once the arguments are valid. */
  readonly connect: () => OwnerConnection;
}

function run(
  command: OperatorCommand,
  connection: OwnerConnection,
  output: CommandOutput,
): Promise<ExitCode> {
  switch (command.kind) {
    case 'create-institution':
      return createInstitution(connection, command.institution, output);
    case 'issue-password-link':
      return issuePasswordLink(connection, { slug: command.slug, email: command.email }, output);
    case 'global-audit':
      return printGlobalAudit(connection, command.query, output);
    case 'reset-mfa':
      return resetMfa(connection, command.email, output);
  }
}

/**
 * The operator command line: pnpm api <command> [flags]. Validates the arguments first and refuses bad ones with exit
 * code 2 before connecting to anything; otherwise runs the command over the table owner's connection, closes it, and
 * returns the command's exit code. An error is printed as one line on standard error, with exit code 1. Nothing
 * secret is ever printed but the one-time setup links that operator:create-institution and
 * operator:issue-password-link exist to print.
 */
export async function runOperatorCli(
  argv: readonly string[],
  dependencies: OperatorCliDependencies,
): Promise<ExitCode> {
  const { output } = dependencies;
  const parsed = parseOperatorArguments(argv);
  if (parsed.kind === 'refused') {
    output.error(`Error: ${parsed.reason}`);
    output.error(USAGE);
    return EXIT_CODES.usage;
  }
  let connection: OwnerConnection;
  try {
    connection = dependencies.connect();
  } catch (error: unknown) {
    output.error(`Error: ${messageOf(error)}`);
    return EXIT_CODES.failed;
  }
  try {
    return await run(parsed.command, connection, output);
  } catch (error: unknown) {
    output.error(`Error: ${messageOf(error)}`);
    return EXIT_CODES.failed;
  } finally {
    await connection.close();
  }
}
