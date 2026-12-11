import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';
import { SCOPE_TYPES, type ScopeType } from './scope';

/** Where an assignment holds. */
export class RoleAssignmentScopeResponse {
  @ApiProperty({ type: String, enum: SCOPE_TYPES })
  readonly type: ScopeType;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'The campus of a campus scope. Absent for institution and own scopes.',
  })
  readonly id?: string;

  constructor(body: FieldsOf<RoleAssignmentScopeResponse>) {
    this.type = body.type;
    // Absent rather than undefined, so the JSON has no id at all.
    if (body.id !== undefined) {
      this.id = body.id;
    }
  }
}

/** A live assignment of a role to a member of the institution. */
export class RoleAssignmentResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, format: 'uuid' })
  readonly roleId: string;

  @ApiProperty({ type: String, format: 'uuid', description: 'The membership that holds the role.' })
  readonly membershipId: string;

  @ApiProperty({ type: () => RoleAssignmentScopeResponse })
  readonly scope: RoleAssignmentScopeResponse;

  constructor(body: FieldsOf<RoleAssignmentResponse>) {
    this.id = body.id;
    this.roleId = body.roleId;
    this.membershipId = body.membershipId;
    this.scope = body.scope;
  }
}

/** A role's live assignments, oldest first. */
export class RoleAssignmentListResponse {
  @ApiProperty({ type: () => [RoleAssignmentResponse] })
  readonly assignments: readonly RoleAssignmentResponse[];

  constructor(body: FieldsOf<RoleAssignmentListResponse>) {
    this.assignments = body.assignments;
  }
}
