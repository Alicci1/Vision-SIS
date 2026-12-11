import { ApiProperty } from '@nestjs/swagger';
import { PERMISSIONS } from './permissions';
import { IsPermissionKeyList } from './role-fields';

/** The whole set of keys a role grants from now on, replacing the set it had. */
export class SetRolePermissionsRequest {
  @ApiProperty({
    type: [String],
    enum: PERMISSIONS,
    description: 'Repeated keys count once. An empty list leaves the role granting nothing.',
  })
  @IsPermissionKeyList()
  readonly permissions: string[];

  constructor(permissions: string[]) {
    this.permissions = permissions;
  }
}
