import { IncomingMessage } from 'node:http';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { ErrorResponse } from '../http/error-response';
import { parseMembershipId, parseRoleAssignmentId, parseRoleId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { AssignRoleRequest } from './assign-role.request';
import { RequirePermission } from './require-permission.decorator';
import { RoleAssignmentParams, RoleParams } from './role-params.request';
import {
  RoleAssignmentListResponse,
  RoleAssignmentResponse,
  RoleAssignmentScopeResponse,
} from './role-assignment.response';
import { RoleAssignmentService, type AssignmentView } from './role-assignment.service';
import { LAST_ROLE_MANAGER, MANAGE_ROLES } from './role-managers';
import { valueOf } from './role-outcome';

const INVALID = 'The request or an id in the path is not valid.';
const ROLE_NOT_FOUND =
  "No live role with this id at this institution: archived, unknown or another school's.";

function assignmentResponse(assignment: AssignmentView): RoleAssignmentResponse {
  const { scope } = assignment;
  return new RoleAssignmentResponse({
    id: assignment.id,
    roleId: assignment.roleId,
    membershipId: assignment.membershipId,
    scope: new RoleAssignmentScopeResponse({
      type: scope.type,
      id: scope.type === 'campus' ? scope.campusId : undefined,
    }),
  });
}

/**
 * Who holds each of the institution's roles, and where: institution-wide, at one campus, or over their own records.
 * Every route needs platform.role.manage institution-wide. An assignment is archived, never deleted.
 */
@Controller('roles/:id/assignments')
export class RoleAssignmentsController {
  constructor(private readonly assignments: RoleAssignmentService) {}

  @Get()
  @RequirePermission(MANAGE_ROLES)
  @ApiOkResponse({
    type: RoleAssignmentListResponse,
    description: 'The live assignments, oldest first.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: ROLE_NOT_FOUND })
  async list(
    @Req() req: IncomingMessage,
    @Param() params: RoleParams,
  ): Promise<RoleAssignmentListResponse> {
    const assignments = valueOf(
      await this.assignments.list(getContext(req), parseRoleId(params.id)),
    );
    return new RoleAssignmentListResponse({ assignments: assignments.map(assignmentResponse) });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(MANAGE_ROLES)
  @ApiCreatedResponse({ type: RoleAssignmentResponse })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description: `${INVALID} Or scope_not_available: department and program scopes are not available yet.`,
  })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'The role, the membership or the campus is not a live one of this institution.',
  })
  @ApiConflictResponse({
    type: ErrorResponse,
    description: 'assignment_exists: the member already holds the role at this scope.',
  })
  async assign(
    @Req() req: IncomingMessage,
    @Param() params: RoleParams,
    @Body() body: AssignRoleRequest,
  ): Promise<RoleAssignmentResponse> {
    const outcome = await this.assignments.assign(getContext(req), parseRoleId(params.id), {
      membershipId: parseMembershipId(body.membershipId),
      scope: { type: body.scope.type, id: body.scope.id },
    });
    return assignmentResponse(valueOf(outcome));
  }

  @Post(':assignmentId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(MANAGE_ROLES)
  @ApiNoContentResponse({
    description: 'Archived: the member no longer holds the role there. The row is kept.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: `${ROLE_NOT_FOUND} Or the assignment is not a live one of this role.`,
  })
  @ApiConflictResponse({ type: ErrorResponse, description: LAST_ROLE_MANAGER })
  async archive(@Req() req: IncomingMessage, @Param() params: RoleAssignmentParams): Promise<void> {
    valueOf(
      await this.assignments.archive(
        getContext(req),
        parseRoleId(params.id),
        parseRoleAssignmentId(params.assignmentId),
      ),
    );
  }
}
