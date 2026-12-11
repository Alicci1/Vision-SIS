import { INSTITUTION_ADMINISTRATOR, seedStarterRoles } from '../access/starter-roles';
import { systemActor } from '../actor';
import type { EmailKey } from '../auth/email-key';
import { passwordSetupLink } from '../auth/password-setup-token';
import type { Tx } from '../db/types';
import { isUniqueViolation } from '../db/unique-violation';
import { parseInstitutionId, type InstitutionId } from '../ids';
import {
  EXIT_CODES,
  messageOf,
  type CommandContext,
  type CommandOutput,
  type ExitCode,
} from './command-context';
import { proveMasterKey } from './master-key-proof';
import { newSetupToken, replaceSetupTokens, type SetupToken } from './setup-link';

/** Every write of the command is recorded under this actor. */
export const CREATE_INSTITUTION_ACTOR = systemActor('create-institution');
// Every school starts with these; Phase 0 has no command or route to choose others. A decision recorded for Ali.
const DEFAULT_LOCALE = 'en-US';
const DEFAULT_CURRENCY = 'USD';
const SLUG_CONSTRAINT = 'institution_slug_key';

/** A school to create, as validated from the command line. */
export interface NewInstitution {
  readonly slug: string;
  readonly name: string;
  /** The canonical name of an IANA time zone, as the runtime resolves it. */
  readonly timeZone: string;
  /** The first administrator's email, as sign-in normalises it. */
  readonly adminEmail: EmailKey;
}

/** The administrator's account, created now or found by its email. */
interface AdminAccount {
  readonly id: string;
  readonly reused: boolean;
  readonly hasPassword: boolean;
  readonly disabled: boolean;
}

/** Thrown inside the transaction when the email is an operator's, so nothing is written. Never leaves this module. */
class OperatorAsAdministrator extends Error {}

/**
 * The administrator's account with the email, reused if it exists, otherwise created without a password. An operator's
 * account is refused: it would become a member, and sign in at the school with no support grant.
 */
async function adminAccount(trx: Tx, email: EmailKey): Promise<AdminAccount> {
  // email is citext, so this finds the account whatever the case it was stored in.
  const existing = await trx
    .selectFrom('platform.account')
    .select(['id', 'password_hash', 'status', 'is_operator'])
    .where('email', '=', email)
    .executeTakeFirst();
  if (existing?.is_operator === true) {
    throw new OperatorAsAdministrator();
  }
  if (existing !== undefined) {
    return {
      id: existing.id,
      reused: true,
      hasPassword: existing.password_hash !== null,
      disabled: existing.status !== 'active',
    };
  }
  const created = await trx
    .insertInto('platform.account')
    .values({ email })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: created.id, reused: false, hasPassword: false, disabled: false };
}

/**
 * The school's first rows, in the transaction runNewInstitution set to it: the starter roles, the administrator's
 * account, membership and Institution administrator assignment at institution scope, and, only when the account has no
 * password, the setup token's hash, which ends any earlier link of the account. An account that has a password keeps
 * it: no token could replace it.
 */
async function writeFirstRows(
  trx: Tx,
  institutionId: InstitutionId,
  input: NewInstitution,
  setup: SetupToken,
): Promise<AdminAccount> {
  await seedStarterRoles(trx, institutionId);
  const admin = await adminAccount(trx, input.adminEmail);
  const membership = await trx
    .insertInto('platform.membership')
    .values({ institution_id: institutionId, account_id: admin.id })
    .returning('id')
    .executeTakeFirstOrThrow();
  const role = await trx
    .selectFrom('platform.role')
    .select('id')
    .where('institution_id', '=', institutionId)
    .where('name', '=', INSTITUTION_ADMINISTRATOR)
    .where('archived_at', 'is', null)
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('platform.role_assignment')
    .values({
      institution_id: institutionId,
      membership_id: membership.id,
      role_id: role.id,
      scope_type: 'institution',
      campus_id: null,
    })
    .execute();
  if (!admin.hasPassword) {
    await replaceSetupTokens(trx, admin.id, setup);
  }
  return admin;
}

/** Why the school was not created, as one line for the operator. */
function reasonNotCreated(error: unknown, input: NewInstitution): string {
  if (error instanceof OperatorAsAdministrator) {
    return `${input.adminEmail} is an operator account, which cannot be a school's administrator: an operator enters a school only under a support grant`;
  }
  return isUniqueViolation(error, SLUG_CONSTRAINT)
    ? `another institution already has the slug ${input.slug}`
    : messageOf(error);
}

/**
 * pnpm api operator:create-institution. First proves the master key on a data key already made, and writes nothing
 * if it does not open it. Then in one transaction, recorded as system:create-institution: the institution, its starter
 * roles, its first administrator (an existing account with the email is reused, unless it is an operator's; otherwise
 * one is created with no password), the membership, the Institution administrator assignment, and, for an account with
 * no password, a one-time password setup token, stored only as its hash. After the commit, outside any transaction, the
 * institution's data key. Then prints the setup link, the one place the token ever appears; an account that already
 * has a password gets no link and signs in with that password. Exit 1 when nothing was created; 3 when the school
 * exists but its key could not be made (its first encryption makes it).
 */
export async function createInstitution(
  context: CommandContext,
  input: NewInstitution,
  output: CommandOutput,
): Promise<ExitCode> {
  const proof = await proveMasterKey(context);
  if (proof.kind === 'refused') {
    output.error(
      `Error: the master key in VISIONSIS_MASTER_KEY does not open the data key of institution ${proof.institutionId} (${proof.reason}), so it is not the master key the existing data keys were made under. Nothing was written.`,
    );
    return EXIT_CODES.failed;
  }
  const setup = newSetupToken(context.clock.now());
  let created: { readonly institutionId: InstitutionId; readonly admin: AdminAccount };
  try {
    created = await context.tenantDb.runNewInstitution(
      CREATE_INSTITUTION_ACTOR,
      async (trx) => {
        const row = await trx
          .insertInto('platform.institution')
          .values({
            slug: input.slug,
            name: input.name,
            time_zone: input.timeZone,
            locale: DEFAULT_LOCALE,
            currency: DEFAULT_CURRENCY,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return parseInstitutionId(row.id);
      },
      async (trx, institutionId) => ({
        institutionId,
        admin: await writeFirstRows(trx, institutionId, input, setup),
      }),
    );
  } catch (error: unknown) {
    output.error(
      `Error: the institution was not created, and nothing was written: ${reasonNotCreated(error, input)}`,
    );
    return EXIT_CODES.failed;
  }
  const { institutionId, admin } = created;
  output.line(`Created institution ${input.slug} (${institutionId}).`);
  if (admin.reused) {
    output.line(`The administrator's account ${input.adminEmail} already existed and was reused.`);
  }
  if (admin.disabled) {
    output.line(`The account is disabled: it cannot sign in until it is enabled again.`);
  }
  let exitCode: ExitCode = EXIT_CODES.ok;
  try {
    await context.keys.forWriting(institutionId);
  } catch (error: unknown) {
    output.error(
      `Error: the institution was created, but its data key was not: ${messageOf(error)}. The institution works without it; its first encryption makes the key.`,
    );
    exitCode = EXIT_CODES.keyNotCreated;
  }
  if (admin.hasPassword) {
    output.line(
      `The account already has a password: the administrator signs in with their existing password. No password setup link was issued.`,
    );
    return exitCode;
  }
  output.line(
    `One-time password setup link for ${input.adminEmail}, valid for 24 hours. Any earlier link of the account no longer works. Send it to the administrator alone:`,
  );
  output.line(passwordSetupLink(`${input.slug}.${context.baseDomain}`, setup.token));
  return exitCode;
}
