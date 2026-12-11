import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RoleAssignmentService } from './role-assignment.service';
import { RoleAssignmentsController } from './role-assignments.controller';
import { RoleService } from './role.service';
import { RolesController } from './roles.controller';

/** The role routes under /roles: the institution's roles, their keys, and who holds them where. */
@Module({
  imports: [AuthModule],
  controllers: [RolesController, RoleAssignmentsController],
  providers: [RoleService, RoleAssignmentService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class RolesModule {}
