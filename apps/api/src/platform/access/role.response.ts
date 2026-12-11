import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';
import { PERMISSIONS } from './permissions';
import { MAX_ROLE_NAME_LENGTH } from './role-fields';

/** A live role of the institution and the keys it grants. */
export class RoleResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, maxLength: MAX_ROLE_NAME_LENGTH, example: 'Registrar' })
  readonly name: string;

  @ApiProperty({
    type: Boolean,
    description: 'Members holding the role must pass multi-factor sign-in.',
  })
  readonly requiresMfa: boolean;

  @ApiProperty({
    type: [String],
    enum: PERMISSIONS,
    description: 'The keys the role grants, each once, in code-point order.',
  })
  readonly permissions: readonly string[];

  constructor(body: FieldsOf<RoleResponse>) {
    this.id = body.id;
    this.name = body.name;
    this.requiresMfa = body.requiresMfa;
    this.permissions = body.permissions;
  }
}

/** The institution's live roles, in name order. */
export class RoleListResponse {
  @ApiProperty({ type: () => [RoleResponse] })
  readonly roles: readonly RoleResponse[];

  constructor(body: FieldsOf<RoleListResponse>) {
    this.roles = body.roles;
  }
}
