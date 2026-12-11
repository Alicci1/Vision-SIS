import { parseArgs } from 'node:util';
import { z } from 'zod';
import { MAX_EMAIL_LENGTH, normaliseEmail, type EmailKey } from '../platform/auth/email-key';
import type { NewInstitution } from '../platform/operator/create-institution.command';
import {
  DEFAULT_AUDIT_LIMIT,
  MAX_AUDIT_LIMIT,
  type GlobalAuditQuery,
} from '../platform/operator/global-audit.command';
import type { PasswordLinkRequest } from '../platform/operator/issue-password-link.command';
import { isSlug } from '../platform/tenancy/host';
import { canonicalTimeZone } from '../platform/tenancy/time-zone';

export const CREATE_INSTITUTION = 'operator:create-institution';
export const GLOBAL_AUDIT = 'operator:global-audit';
export const RESET_MFA = 'operator:reset-mfa';
export const ISSUE_PASSWORD_LINK = 'operator:issue-password-link';

/** The longest name a school may have, counted as Unicode code points. */
export const MAX_INSTITUTION_NAME_LENGTH = 200;

/**
 * Slugs no school may take: each is the first label of an address under the base domain that names a service, not a
 * school. A label starting xn-- (punycode) is refused too, as it would show as another name in a browser.
 */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'www',
  'api',
  'admin',
  'app',
  'localhost',
  'mail',
  'operator',
]);
const PUNYCODE_PREFIX = 'xn--';

/** What the command line prints with every refusal of its arguments. */
export const USAGE = [
  'Usage:',
  `  pnpm api ${CREATE_INSTITUTION} --slug <slug> --name <name> --time-zone <IANA zone> --admin-email <email>`,
  `  pnpm api ${ISSUE_PASSWORD_LINK} --slug <slug> --email <email>`,
  `  pnpm api ${GLOBAL_AUDIT} [--since <ISO 8601 date-time>] [--limit <1 to ${String(MAX_AUDIT_LIMIT)}, default ${String(DEFAULT_AUDIT_LIMIT)}>]`,
  `  pnpm api ${RESET_MFA} --email <email>`,
].join('\n');

/** A command the arguments ask for, with its validated input. */
export type OperatorCommand =
  | { readonly kind: 'create-institution'; readonly institution: NewInstitution }
  | ({ readonly kind: 'issue-password-link' } & PasswordLinkRequest)
  | { readonly kind: 'global-audit'; readonly query: GlobalAuditQuery }
  | { readonly kind: 'reset-mfa'; readonly email: EmailKey };

/** The arguments as a command, or why they were refused. */
export type ParsedArguments =
  | { readonly kind: 'command'; readonly command: OperatorCommand }
  | { readonly kind: 'refused'; readonly reason: string };

/** Thrown inside this module for an argument that cannot be used. Never leaves it. */
class ArgumentError extends Error {}

// Control characters (Cc) and format characters (Cf): invisible, or changing how the text around them shows, such as
// the zero-width space and the right-to-left override.
const INVISIBLE_CHARACTER = /[\p{Cc}\p{Cf}]/u;
// What the database accepts as an email (account_email_format), with no whitespace of any kind.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const LIMIT_PATTERN = /^[1-9][0-9]*$/;
const sinceSchema = z.iso.datetime({ offset: true });

/** The one value given for a flag. Each flag is given once: a repeated one is refused, not overridden. */
function one(values: readonly string[] | undefined, flag: string): string | undefined {
  if (values !== undefined && values.length > 1) {
    throw new ArgumentError(`--${flag} is given more than once`);
  }
  return values?.[0];
}

function required(values: readonly string[] | undefined, flag: string): string {
  const value = one(values, flag);
  if (value === undefined) {
    throw new ArgumentError(`--${flag} is required`);
  }
  return value;
}

/** The flags' values: each flag a string, given once at most, and nothing else on the command line. */
function flagsOf<F extends string>(
  args: readonly string[],
  flags: readonly F[],
): Partial<Record<F, string[]>> {
  const options: Record<string, { type: 'string'; multiple: true }> = {};
  for (const flag of flags) {
    options[flag] = { type: 'string', multiple: true };
  }
  const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options });
  const given: Partial<Record<F, string[]>> = {};
  for (const flag of flags) {
    const value = values[flag];
    if (Array.isArray(value)) {
      given[flag] = value.filter((item) => typeof item === 'string');
    }
  }
  return given;
}

/** The email given for the flag, as sign-in normalises it, if the database could hold it as an account's. */
function emailOf(value: string, flag: string): EmailKey {
  const email = normaliseEmail(value);
  if (
    email.length > MAX_EMAIL_LENGTH ||
    INVISIBLE_CHARACTER.test(email) ||
    !EMAIL_PATTERN.test(email)
  ) {
    throw new ArgumentError(
      `--${flag} must be an email address of at most ${String(MAX_EMAIL_LENGTH)} characters, with no invisible characters`,
    );
  }
  return email;
}

/** The slug given, if it is one: a DNS label, as host resolution reads it. */
function slugOf(value: string): string {
  if (!isSlug(value)) {
    throw new ArgumentError(
      '--slug must be 1 to 63 lowercase letters, digits or hyphens, not starting or ending with a hyphen',
    );
  }
  return value;
}

/** The slug for a new school: a slug that is not reserved. */
function newSlugOf(value: string): string {
  const slug = slugOf(value);
  if (RESERVED_SLUGS.has(slug) || slug.startsWith(PUNYCODE_PREFIX)) {
    throw new ArgumentError(
      `--slug ${slug} is reserved: it would name a service address, or start with ${PUNYCODE_PREFIX}`,
    );
  }
  return slug;
}

/** The school's name, trimmed: not blank, at most 200 characters, and with no invisible characters. */
function nameOf(value: string): string {
  const name = value.trim();
  // Array.from walks the string by code point, as the limit counts.
  if (
    name === '' ||
    Array.from(name).length > MAX_INSTITUTION_NAME_LENGTH ||
    INVISIBLE_CHARACTER.test(name)
  ) {
    throw new ArgumentError(
      `--name must be 1 to ${String(MAX_INSTITUTION_NAME_LENGTH)} characters, with no control or invisible characters`,
    );
  }
  return name;
}

function institutionOf(args: readonly string[]): NewInstitution {
  const values = flagsOf(args, ['slug', 'name', 'time-zone', 'admin-email']);
  const slug = newSlugOf(required(values.slug, 'slug'));
  const name = nameOf(required(values.name, 'name'));
  const timeZone = canonicalTimeZone(required(values['time-zone'], 'time-zone'));
  if (timeZone === null) {
    throw new ArgumentError(
      '--time-zone must be an IANA time zone name, such as America/Los_Angeles',
    );
  }
  const adminEmail = emailOf(required(values['admin-email'], 'admin-email'), 'admin-email');
  return { slug, name, timeZone, adminEmail };
}

function passwordLinkOf(args: readonly string[]): PasswordLinkRequest {
  const values = flagsOf(args, ['slug', 'email']);
  return {
    slug: slugOf(required(values.slug, 'slug')),
    email: emailOf(required(values.email, 'email'), 'email'),
  };
}

function resetEmailOf(args: readonly string[]): EmailKey {
  const values = flagsOf(args, ['email']);
  return emailOf(required(values.email, 'email'), 'email');
}

function auditQueryOf(args: readonly string[]): GlobalAuditQuery {
  const values = flagsOf(args, ['since', 'limit']);
  const since = one(values.since, 'since');
  if (since !== undefined && !sinceSchema.safeParse(since).success) {
    throw new ArgumentError('--since must be an ISO 8601 date-time, such as 2026-12-10T09:00:00Z');
  }
  const limit = one(values.limit, 'limit');
  const count = limit === undefined ? DEFAULT_AUDIT_LIMIT : Number(limit);
  if (limit !== undefined && (!LIMIT_PATTERN.test(limit) || count > MAX_AUDIT_LIMIT)) {
    throw new ArgumentError(`--limit must be a whole number from 1 to ${String(MAX_AUDIT_LIMIT)}`);
  }
  return { since: since === undefined ? null : new Date(since), limit: count };
}

function commandOf(argv: readonly string[]): OperatorCommand {
  const [name, ...args] = argv;
  switch (name) {
    case CREATE_INSTITUTION:
      return { kind: 'create-institution', institution: institutionOf(args) };
    case ISSUE_PASSWORD_LINK:
      return { kind: 'issue-password-link', ...passwordLinkOf(args) };
    case GLOBAL_AUDIT:
      return { kind: 'global-audit', query: auditQueryOf(args) };
    case RESET_MFA:
      return { kind: 'reset-mfa', email: resetEmailOf(args) };
    case undefined:
      throw new ArgumentError('no command given');
    default:
      throw new ArgumentError(`unknown command ${name}`);
  }
}

/**
 * Reads the command line's arguments: the command, then its flags, each given once as --flag value or --flag=value.
 * Refuses anything else, and any value the command cannot use, before anything is connected to.
 */
export function parseOperatorArguments(argv: readonly string[]): ParsedArguments {
  try {
    return { kind: 'command', command: commandOf(argv) };
  } catch (error: unknown) {
    // parseArgs throws a TypeError, with a code, for an unknown flag, a missing value or a positional argument.
    if (error instanceof ArgumentError || error instanceof TypeError) {
      return { kind: 'refused', reason: error.message };
    }
    throw error;
  }
}
