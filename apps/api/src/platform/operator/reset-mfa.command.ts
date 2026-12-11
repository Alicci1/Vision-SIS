import { sql } from 'kysely';
import { systemActor } from '../actor';
import type { EmailKey } from '../auth/email-key';
import {
  EXIT_CODES,
  type CommandContext,
  type CommandOutput,
  type ExitCode,
} from './command-context';

/** The reset is recorded under this actor. */
export const RESET_MFA_ACTOR = systemActor('reset-mfa');

/**
 * pnpm api operator:reset-mfa. For a person who lost their second factor: in one statement, so one transaction,
 * recorded as system:reset-mfa, clears the account's secret, its confirmed enrolment and its last accepted step, and
 * moves its session counter up by one, which ends every session it has at every school. The account enrols again at
 * its next sign-in. Written as the table's owner, which the account's multi-factor trigger lets through; the app role
 * can never do this. The global audit log records the secret only as changed. Exit 1, changing nothing, when no account
 * has the email.
 */
export async function resetMfa(
  context: CommandContext,
  email: EmailKey,
  output: CommandOutput,
): Promise<ExitCode> {
  const reset = await context.systemDb.run(
    (trx) =>
      trx
        .updateTable('platform.account')
        .set({
          mfa_secret_enc: null,
          mfa_enrolled_at: null,
          mfa_last_step: null,
          session_epoch: sql<string>`session_epoch + 1`,
        })
        // email is citext: found whatever the case it was stored in.
        .where('email', '=', email)
        .returning('id')
        .executeTakeFirst(),
    { actor: RESET_MFA_ACTOR },
  );
  if (reset === undefined) {
    output.error(`Error: no account has the email ${email}. Nothing was changed.`);
    return EXIT_CODES.failed;
  }
  output.line(
    `Reset multi-factor sign-in for ${email} and ended every session of the account at every school. It enrols again at its next sign-in.`,
  );
  return EXIT_CODES.ok;
}
