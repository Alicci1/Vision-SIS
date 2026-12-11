import { Module } from '@nestjs/common';
import { Access } from './access.service';
import { PermissionGuard } from './permission.guard';

/**
 * Permission checks (Access) and the guard behind RequirePermission. A module whose routes use RequirePermission imports
 * this module and AuthModule, which re-exports it. The role routes are RolesModule's.
 */
@Module({
  providers: [Access, PermissionGuard],
  exports: [Access, PermissionGuard],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only carries its decorator
export class AccessModule {}
