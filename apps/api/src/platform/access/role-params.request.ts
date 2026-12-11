import { ApiProperty } from '@nestjs/swagger';
import { IsUuid } from '../http/is-uuid';

/** The role a route under /roles/:id is about. */
export class RoleParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }
}

/** The role and the assignment of it a route under /roles/:id/assignments/:assignmentId is about. */
export class RoleAssignmentParams {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly id: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUuid()
  readonly assignmentId: string;

  constructor(id: string, assignmentId: string) {
    this.id = id;
    this.assignmentId = assignmentId;
  }
}
