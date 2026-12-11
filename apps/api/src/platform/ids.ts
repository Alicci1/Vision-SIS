import { z } from 'zod';

const institutionIdSchema = z.uuid().brand<'InstitutionId'>();
const accountIdSchema = z.uuid().brand<'AccountId'>();
const sessionIdSchema = z.uuid().brand<'SessionId'>();

/** The id of an institution. Only parseInstitutionId produces one. */
export type InstitutionId = z.infer<typeof institutionIdSchema>;
/** The id of a global sign-in account. Only parseAccountId produces one. */
export type AccountId = z.infer<typeof accountIdSchema>;
/** The id of a sign-in session at one institution. Only parseSessionId produces one. */
export type SessionId = z.infer<typeof sessionIdSchema>;

function parseUuid<S extends z.ZodType>(schema: S, value: unknown, label: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    // The value is left out on purpose: it may come from a request and end up in a log.
    throw new Error(`Invalid ${label}: expected a UUID`);
  }
  return result.data;
}

/** Checks that value is a UUID and brands it as an institution id. Throws otherwise. */
export function parseInstitutionId(value: unknown): InstitutionId {
  return parseUuid(institutionIdSchema, value, 'institution id');
}

/** Checks that value is a UUID and brands it as an account id. Throws otherwise. */
export function parseAccountId(value: unknown): AccountId {
  return parseUuid(accountIdSchema, value, 'account id');
}

/** Checks that value is a UUID and brands it as a session id. Throws otherwise. */
export function parseSessionId(value: unknown): SessionId {
  return parseUuid(sessionIdSchema, value, 'session id');
}
