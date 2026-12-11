import { HttpStatus } from '@nestjs/common';
import { ApiError, ErrorResponse } from '../http/error-response';

/** Why a change to roles or assignments was refused. */
export const ROLE_REFUSALS = [
  'role_not_found',
  'source_role_not_found',
  'membership_not_found',
  'campus_not_found',
  'assignment_not_found',
  'role_name_taken',
  'assignment_exists',
  'scope_not_available',
  'last_role_manager',
] as const;
export type RoleRefusal = (typeof ROLE_REFUSALS)[number];

/** What a role or assignment service call came to: its value, or why it was refused. */
export type Outcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: RoleRefusal };

/** A call that succeeded with the value. */
export function done<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

/** A call that was refused. */
export function refused(refusal: RoleRefusal): Outcome<never> {
  return { ok: false, refusal };
}

// An id of another school is answered exactly like an unknown one, so a response never tells that it exists.
const NOT_FOUND = 'not_found';
const NO_SUCH_ROLE = 'No such role at this institution.';

/** The status and body that answer a refusal. */
function refusalResponse(refusal: RoleRefusal): readonly [HttpStatus, ErrorResponse] {
  switch (refusal) {
    case 'role_not_found':
      return [HttpStatus.NOT_FOUND, new ErrorResponse({ error: NOT_FOUND, message: NO_SUCH_ROLE })];
    case 'source_role_not_found':
      return [
        HttpStatus.NOT_FOUND,
        new ErrorResponse({
          error: NOT_FOUND,
          message: 'No such role to copy at this institution.',
          fields: { copyFromRoleId: NO_SUCH_ROLE },
        }),
      ];
    case 'membership_not_found':
      return [
        HttpStatus.NOT_FOUND,
        new ErrorResponse({
          error: NOT_FOUND,
          message: 'No such member at this institution.',
          fields: { membershipId: 'No such membership at this institution.' },
        }),
      ];
    case 'campus_not_found':
      return [
        HttpStatus.NOT_FOUND,
        new ErrorResponse({
          error: NOT_FOUND,
          message: 'No such campus at this institution.',
          fields: { 'scope.id': 'No such campus at this institution.' },
        }),
      ];
    case 'assignment_not_found':
      return [
        HttpStatus.NOT_FOUND,
        new ErrorResponse({ error: NOT_FOUND, message: 'No such assignment of this role.' }),
      ];
    case 'role_name_taken':
      return [
        HttpStatus.CONFLICT,
        new ErrorResponse({
          error: 'role_name_taken',
          message: 'Another role at this institution has this name.',
          fields: { name: 'name is taken by another role at this institution' },
        }),
      ];
    case 'assignment_exists':
      return [
        HttpStatus.CONFLICT,
        new ErrorResponse({
          error: 'assignment_exists',
          message: 'The member already holds this role at this scope.',
        }),
      ];
    case 'scope_not_available':
      return [
        HttpStatus.BAD_REQUEST,
        new ErrorResponse({
          error: 'scope_not_available',
          message: 'Roles cannot be assigned at this scope yet.',
          fields: { 'scope.type': 'department and program scopes are not available yet' },
        }),
      ];
    case 'last_role_manager':
      return [
        HttpStatus.CONFLICT,
        new ErrorResponse({
          error: 'last_role_manager',
          message:
            'This change would leave nobody at this institution who can manage roles. Give another member platform.role.manage first.',
        }),
      ];
    default: {
      const unknown: never = refusal;
      throw new Error(`Unknown role refusal: ${String(unknown)}`);
    }
  }
}

/** The outcome's value. Throws the refusal's API error when it was refused. */
export function valueOf<T>(outcome: Outcome<T>): T {
  if (outcome.ok) {
    return outcome.value;
  }
  const [status, body] = refusalResponse(outcome.refusal);
  throw new ApiError(status, body);
}
