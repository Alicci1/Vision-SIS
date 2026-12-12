import { z } from 'zod';

const uuidSchema = z.uuid();
const institutionIdSchema = z.uuid().brand<'InstitutionId'>();
const accountIdSchema = z.uuid().brand<'AccountId'>();
const sessionIdSchema = z.uuid().brand<'SessionId'>();
const membershipIdSchema = z.uuid().brand<'MembershipId'>();
const campusIdSchema = z.uuid().brand<'CampusId'>();
const roleIdSchema = z.uuid().brand<'RoleId'>();
const roleAssignmentIdSchema = z.uuid().brand<'RoleAssignmentId'>();
const departmentIdSchema = z.uuid().brand<'DepartmentId'>();
const programIdSchema = z.uuid().brand<'ProgramId'>();
const supportGrantIdSchema = z.uuid().brand<'SupportGrantId'>();
const customFieldIdSchema = z.uuid().brand<'CustomFieldId'>();
const outboxEventIdSchema = z.uuid().brand<'OutboxEventId'>();
const jobIdSchema = z.uuid().brand<'JobId'>();
const fileIdSchema = z.uuid().brand<'FileId'>();

/** The id of an institution. Only parseInstitutionId produces one. */
export type InstitutionId = z.infer<typeof institutionIdSchema>;
/** The id of a global sign-in account. Only parseAccountId produces one. */
export type AccountId = z.infer<typeof accountIdSchema>;
/** The id of a sign-in session at one institution. Only parseSessionId produces one. */
export type SessionId = z.infer<typeof sessionIdSchema>;
/** The id of an account's membership of one institution. Only parseMembershipId produces one. */
export type MembershipId = z.infer<typeof membershipIdSchema>;
/** The id of a campus. Only parseCampusId produces one. */
export type CampusId = z.infer<typeof campusIdSchema>;
/** The id of a permission role. Only parseRoleId produces one. */
export type RoleId = z.infer<typeof roleIdSchema>;
/** The id of a role's assignment to a member. Only parseRoleAssignmentId produces one. */
export type RoleAssignmentId = z.infer<typeof roleAssignmentIdSchema>;
/** The id of a department, as a permission check names it. Its table arrives in a later phase. */
export type DepartmentId = z.infer<typeof departmentIdSchema>;
/** The id of a program, as a permission check names it. Its table arrives in a later phase. */
export type ProgramId = z.infer<typeof programIdSchema>;
/** The id of a support grant that lets an operator into one institution. Only parseSupportGrantId produces one. */
export type SupportGrantId = z.infer<typeof supportGrantIdSchema>;

/** The id of a custom field definition. Only parseCustomFieldId produces one. */
export type CustomFieldId = z.infer<typeof customFieldIdSchema>;
/** The id of an event in the outbox. Only parseOutboxEventId produces one. */
export type OutboxEventId = z.infer<typeof outboxEventIdSchema>;
/** The id of a background job. Only parseJobId produces one. */
export type JobId = z.infer<typeof jobIdSchema>;
/** The id of a stored file. Only parseFileId produces one. */
export type FileId = z.infer<typeof fileIdSchema>;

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

/** Checks that value is a UUID and brands it as a membership id. Throws otherwise. */
export function parseMembershipId(value: unknown): MembershipId {
  return parseUuid(membershipIdSchema, value, 'membership id');
}

/** Checks that value is a UUID and brands it as a campus id. Throws otherwise. */
export function parseCampusId(value: unknown): CampusId {
  return parseUuid(campusIdSchema, value, 'campus id');
}

/** Checks that value is a UUID and brands it as a role id. Throws otherwise. */
export function parseRoleId(value: unknown): RoleId {
  return parseUuid(roleIdSchema, value, 'role id');
}

/** Checks that value is a UUID and brands it as a role assignment id. Throws otherwise. */
export function parseRoleAssignmentId(value: unknown): RoleAssignmentId {
  return parseUuid(roleAssignmentIdSchema, value, 'role assignment id');
}

/** Checks that value is a UUID and brands it as a department id. Throws otherwise. */
export function parseDepartmentId(value: unknown): DepartmentId {
  return parseUuid(departmentIdSchema, value, 'department id');
}

/** Checks that value is a UUID and brands it as a program id. Throws otherwise. */
export function parseProgramId(value: unknown): ProgramId {
  return parseUuid(programIdSchema, value, 'program id');
}

/** Checks that value is a UUID and brands it as a support grant id. Throws otherwise. */
export function parseSupportGrantId(value: unknown): SupportGrantId {
  return parseUuid(supportGrantIdSchema, value, 'support grant id');
}

/** Checks that value is a UUID and brands it as a custom field definition id. Throws otherwise. */
export function parseCustomFieldId(value: unknown): CustomFieldId {
  return parseUuid(customFieldIdSchema, value, 'custom field id');
}

/** Checks that value is a UUID and brands it as an outbox event id. Throws otherwise. */
export function parseOutboxEventId(value: unknown): OutboxEventId {
  return parseUuid(outboxEventIdSchema, value, 'outbox event id');
}

/** Checks that value is a UUID and brands it as a job id. Throws otherwise. */
export function parseJobId(value: unknown): JobId {
  return parseUuid(jobIdSchema, value, 'job id');
}

/** Checks that value is a UUID and brands it as a file id. Throws otherwise. */
export function parseFileId(value: unknown): FileId {
  return parseUuid(fileIdSchema, value, 'file id');
}

/** True when value is a UUID as the id parsers accept it. For request validation, so it never disagrees with them. */
export function isUuid(value: unknown): value is string {
  return uuidSchema.safeParse(value).success;
}
