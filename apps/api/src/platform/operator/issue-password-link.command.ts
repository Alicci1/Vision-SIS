import { systemActor } from '../actor';
import { ACTIVE_ACCOUNT } from '../auth/account.service';
import type { EmailKey } from '../auth/email-key';
import { ACTIVE_MEMBERSHIP } from '../auth/membership.service';
import { passwordSetupLink } from '../auth/password-setup-token';
import { parseInstitutionId } from '../ids';
import {
  EXIT_CODES,
  type CommandContext,
  type CommandOutput,
  type ExitCode,
} from './command-context';
import { newSetupToken, replaceSetupTokens } from './setup-link';

/** Every write of the command is recorded under this actor. */
export const ISSUE_PASSWORD_LINK_ACTOR = systemActor('issue-password-link');

/** Whose link to issue: the account with the email, at the school with the slug. */
export interface PasswordLinkRequest {
  readonly slug: string;
  /** As sign-in normalises it. */
  readonly email: EmailKey;
}

/** What the transaction found: the link was stored, or why not. */
type Issued =
  | { readonly kind: 'issued'; readonly disabled: boolean }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * pnpm api operator:issue-password-link. A new one-time password setup link for a person who has no password yet,
 * because the first link expired, was lost, or was never seen. The account must be an active member of the school and
 * have no password: a link never replaces a password. In one transaction of the school's, recorded as
 * system:issue-password-link and holding the account's row so a password cannot be set meanwhile: every unused link of
 * the account is ended, and the new token's hash stored. Then prints the link, the one place the token ever appears.
 * Exit 1, issuing nothing, for an unknown school or email, an account that is not an active member there, or one that
 * has a password.
 */
export async function issuePasswordLink(
  context: CommandContext,
  request: PasswordLinkRequest,
  output: CommandOutput,
): Promise<ExitCode> {
  const { slug, email } = request;
  const institution = await context.systemDb.run((trx) =>
    trx.selectFrom('platform.institution').select('id').where('slug', '=', slug).executeTakeFirst(),
  );
  if (institution === undefined) {
    output.error(`Error: no institution has the slug ${slug}. No link was issued.`);
    return EXIT_CODES.failed;
  }
  const institutionId = parseInstitutionId(institution.id);
  const setup = newSetupToken(context.clock.now());
  const ctx = { institutionId, accountId: null, actor: ISSUE_PASSWORD_LINK_ACTOR };
  const issued = await context.tenantDb.run(ctx, async (trx): Promise<Issued> => {
    // email is citext: found whatever the case it was stored in.
    const account = await trx
      .selectFrom('platform.account')
      .select(['id', 'password_hash', 'status'])
      .where('email', '=', email)
      .forUpdate()
      .executeTakeFirst();
    if (account === undefined) {
      return { kind: 'refused', reason: `no account has the email ${email}` };
    }
    if (account.password_hash !== null) {
      return {
        kind: 'refused',
        reason: `the account ${email} already has a password, which it signs in with; a link would replace it`,
      };
    }
    const membership = await trx
      .selectFrom('platform.membership')
      .select('id')
      .where('institution_id', '=', institutionId)
      .where('account_id', '=', account.id)
      .where('status', '=', ACTIVE_MEMBERSHIP)
      .executeTakeFirst();
    if (membership === undefined) {
      return { kind: 'refused', reason: `the account ${email} is not an active member of ${slug}` };
    }
    await replaceSetupTokens(trx, account.id, setup);
    return { kind: 'issued', disabled: account.status !== ACTIVE_ACCOUNT };
  });
  if (issued.kind === 'refused') {
    output.error(`Error: ${issued.reason}. No link was issued.`);
    return EXIT_CODES.failed;
  }
  if (issued.disabled) {
    output.line(`The account is disabled: it cannot sign in until it is enabled again.`);
  }
  output.line(
    `One-time password setup link for ${email} at ${slug}, valid for 24 hours. Any earlier link of the account no longer works. Send it to the person alone:`,
  );
  output.line(passwordSetupLink(`${slug}.${context.baseDomain}`, setup.token));
  return EXIT_CODES.ok;
}
