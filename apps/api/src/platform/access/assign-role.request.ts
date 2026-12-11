import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { buildMessage, IsIn, IsObject, ValidateBy, ValidateNested } from 'class-validator';
import { IsUuid } from '../http/is-uuid';
import { isUuid } from '../ids';
import { SCOPE_TYPES, type ScopeType } from './scope';

// The scope types that name a thing at that scope. Institution scopes name none (the institution is the request's) and
// own scopes none (the holder's own records).
const SCOPE_TYPES_WITH_ID: readonly string[] = ['campus', 'department', 'program'];
const SCOPE_TYPES_WITHOUT_ID: readonly string[] = ['institution', 'own'];

/** True when the scope's id fits its type: a UUID for a type that names a thing, absent for one that does not. */
function idFitsType(id: unknown, scope: object | undefined): boolean {
  if (!(scope instanceof AssignmentScopeRequest)) {
    return false;
  }
  if (SCOPE_TYPES_WITH_ID.includes(scope.type)) {
    return isUuid(id);
  }
  // An unknown type is reported on the type alone.
  return SCOPE_TYPES_WITHOUT_ID.includes(scope.type)
    ? id === undefined
    : id === undefined || isUuid(id);
}

/** Request validation: the scope's id is given exactly when its type names a thing, and is then a UUID. */
function FitsScopeType(): PropertyDecorator {
  return ValidateBy({
    name: 'fitsScopeType',
    validator: {
      validate: (value: unknown, args): boolean => idFitsType(value, args?.object),
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property must be a UUID for a campus, department or program scope, and absent for an institution or own scope`,
      ),
    },
  });
}

/** Where an assignment holds. */
export class AssignmentScopeRequest {
  @ApiProperty({ type: String, enum: SCOPE_TYPES })
  @IsIn(SCOPE_TYPES)
  readonly type: ScopeType;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description:
      "The campus of a campus scope. Absent for an institution scope and for own (the holder's own records). Department and program scopes are not available yet.",
  })
  @FitsScopeType()
  readonly id?: string;

  constructor(type: ScopeType, id?: string) {
    this.type = type;
    this.id = id;
  }
}

/** A member of the institution to hold the role, and where. */
export class AssignRoleRequest {
  @ApiProperty({ type: String, format: 'uuid', description: 'The membership that holds the role.' })
  @IsUuid()
  readonly membershipId: string;

  @ApiProperty({ type: () => AssignmentScopeRequest })
  @IsObject()
  @ValidateNested()
  @Type(() => AssignmentScopeRequest)
  readonly scope: AssignmentScopeRequest;

  constructor(membershipId: string, scope: AssignmentScopeRequest) {
    this.membershipId = membershipId;
    this.scope = scope;
  }
}
