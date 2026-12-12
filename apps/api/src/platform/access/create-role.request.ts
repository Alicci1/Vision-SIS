import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { buildMessage, IsBoolean, ValidateBy, ValidateIf } from 'class-validator';
import { NormalizeToNfc } from '../http/display-name';
import { IsUuid } from '../http/is-uuid';
import { PERMISSIONS } from './permissions';
import { IsPermissionKeyList, IsRoleName, MAX_ROLE_NAME_LENGTH } from './role-fields';

/** True when the request is a copy: copyFromRoleId is given, so requiresMfa and permissions come from the source. */
function isCopy(request: CreateRoleRequest): boolean {
  return request.copyFromRoleId !== undefined;
}

/** Request validation: a copy names only its name and its source. */
function CopiesAlone(): PropertyDecorator {
  return ValidateBy({
    name: 'copiesAlone',
    validator: {
      validate: (_value: unknown, args): boolean =>
        args?.object instanceof CreateRoleRequest &&
        args.object.requiresMfa === undefined &&
        args.object.permissions === undefined,
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property cannot be combined with requiresMfa or permissions: a copy takes both from its source`,
      ),
    },
  });
}

/**
 * A new role of the institution: a blank one, with its name, whether it requires multi-factor sign-in, and its keys;
 * or a copy of one of the institution's roles, with its name and the source, whose keys and MFA setting it takes.
 */
export class CreateRoleRequest {
  @ApiProperty({
    type: String,
    maxLength: MAX_ROLE_NAME_LENGTH,
    example: 'Admissions office',
    description: 'Stored in Unicode NFC. Unique among the live roles, ignoring case.',
  })
  @NormalizeToNfc()
  @IsRoleName()
  readonly name: string;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Whether members holding the role must pass multi-factor sign-in. Required unless copying.',
  })
  @ValidateIf((request: CreateRoleRequest) => !isCopy(request))
  @IsBoolean()
  readonly requiresMfa?: boolean;

  @ApiPropertyOptional({
    type: [String],
    enum: PERMISSIONS,
    description: 'The keys the role grants. Required unless copying. Repeated keys count once.',
  })
  @ValidateIf((request: CreateRoleRequest) => !isCopy(request))
  @IsPermissionKeyList()
  readonly permissions?: string[];

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Copy this role of the institution: its keys and whether it requires MFA.',
  })
  @ValidateIf((request: CreateRoleRequest) => isCopy(request))
  @IsUuid()
  @CopiesAlone()
  readonly copyFromRoleId?: string;

  constructor(
    name: string,
    requiresMfa?: boolean,
    permissions?: string[],
    copyFromRoleId?: string,
  ) {
    this.name = name;
    this.requiresMfa = requiresMfa;
    this.permissions = permissions;
    this.copyFromRoleId = copyFromRoleId;
  }
}
