import { IncomingMessage } from 'node:http';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response';
import { parseRoleId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { CreateRoleRequest } from './create-role.request';
import { parsePermissionKeys } from './permissions';
import { RequirePermission } from './require-permission.decorator';
import { LAST_ROLE_MANAGER, MANAGE_ROLES } from './role-managers';
import { RoleParams } from './role-params.request';
import { valueOf } from './role-outcome';
import type { RoleView } from './role-queries';
import { RoleListResponse, RoleResponse } from './role.response';
import { RoleService, type NewRole } from './role.service';
import { SetRolePermissionsRequest } from './set-role-permissions.request';
import { UpdateRoleRequest } from './update-role.request';

const INVALID = 'The request or the role id is not valid.';
const NOT_FOUND =
  "No live role with this id at this institution: archived, unknown or another school's.";
const NAME_TAKEN =
  'role_name_taken: another live role at this institution has the name, ignoring case.';

function roleResponse(role: RoleView): RoleResponse {
  return new RoleResponse({
    id: role.id,
    name: role.name,
    requiresMfa: role.requiresMfa,
    permissions: role.permissions,
  });
}

/** The role a create request describes. Its combination of fields was validated with the request. */
function newRole(body: CreateRoleRequest): NewRole {
  if (body.copyFromRoleId !== undefined) {
    return { kind: 'copy', name: body.name, copyFromRoleId: parseRoleId(body.copyFromRoleId) };
  }
  if (body.requiresMfa === undefined || body.permissions === undefined) {
    throw new Error('A blank role request without requiresMfa or permissions passed validation');
  }
  return {
    kind: 'blank',
    name: body.name,
    requiresMfa: body.requiresMfa,
    permissions: parsePermissionKeys(body.permissions),
  };
}

/**
 * The institution's own roles: each a name, whether its holders must pass multi-factor sign-in, and the permission keys
 * it grants. Every route needs platform.role.manage institution-wide. Nothing is deleted: there is no DELETE route.
 */
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RoleService) {}

  @Get()
  @RequirePermission(MANAGE_ROLES)
  @ApiOkResponse({
    type: RoleListResponse,
    description: 'The live roles, in code-point order of name.',
  })
  async list(@Req() req: IncomingMessage): Promise<RoleListResponse> {
    const roles = await this.roles.list(getContext(req));
    return new RoleListResponse({ roles: roles.map(roleResponse) });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(MANAGE_ROLES)
  @ApiCreatedResponse({ type: RoleResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'The role to copy is not a live role of this institution.',
  })
  @ApiConflictResponse({ type: ErrorResponse, description: NAME_TAKEN })
  async create(
    @Req() req: IncomingMessage,
    @Body() body: CreateRoleRequest,
  ): Promise<RoleResponse> {
    return roleResponse(valueOf(await this.roles.create(getContext(req), newRole(body))));
  }

  @Patch(':id')
  @RequirePermission(MANAGE_ROLES)
  @ApiOkResponse({ type: RoleResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  @ApiConflictResponse({ type: ErrorResponse, description: NAME_TAKEN })
  async update(
    @Req() req: IncomingMessage,
    @Param() params: RoleParams,
    @Body() body: UpdateRoleRequest,
  ): Promise<RoleResponse> {
    const outcome = await this.roles.update(getContext(req), parseRoleId(params.id), {
      name: body.name,
      requiresMfa: body.requiresMfa,
    });
    return roleResponse(valueOf(outcome));
  }

  @Put(':id/permissions')
  @RequirePermission(MANAGE_ROLES)
  @ApiOkResponse({ type: RoleResponse, description: 'The role with its new set of keys.' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  @ApiConflictResponse({ type: ErrorResponse, description: LAST_ROLE_MANAGER })
  async setPermissions(
    @Req() req: IncomingMessage,
    @Param() params: RoleParams,
    @Body() body: SetRolePermissionsRequest,
  ): Promise<RoleResponse> {
    const outcome = await this.roles.setPermissions(
      getContext(req),
      parseRoleId(params.id),
      parsePermissionKeys(body.permissions),
    );
    return roleResponse(valueOf(outcome));
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(MANAGE_ROLES)
  @ApiNoContentResponse({
    description: 'Archived: the role grants and requires nothing from now on. The row is kept.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  @ApiConflictResponse({ type: ErrorResponse, description: LAST_ROLE_MANAGER })
  async archive(@Req() req: IncomingMessage, @Param() params: RoleParams): Promise<void> {
    valueOf(await this.roles.archive(getContext(req), parseRoleId(params.id)));
  }
}
