import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, ValidateIf } from 'class-validator';
import { NormalizeToNfc } from '../http/display-name';
import { IsRoleName, MAX_ROLE_NAME_LENGTH } from './role-fields';

/** A change to a role: a new name, whether it requires multi-factor sign-in, or both. What is absent stays. */
export class UpdateRoleRequest {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_ROLE_NAME_LENGTH,
    example: 'Records office',
    description: 'Stored in Unicode NFC. Unique among the live roles, ignoring case.',
  })
  @NormalizeToNfc()
  @ValidateIf((request: UpdateRoleRequest) => request.name !== undefined)
  @IsRoleName()
  readonly name?: string;

  @ApiPropertyOptional({ type: Boolean })
  @ValidateIf((request: UpdateRoleRequest) => request.requiresMfa !== undefined)
  @IsBoolean()
  readonly requiresMfa?: boolean;

  constructor(name?: string, requiresMfa?: boolean) {
    this.name = name;
    this.requiresMfa = requiresMfa;
  }
}
