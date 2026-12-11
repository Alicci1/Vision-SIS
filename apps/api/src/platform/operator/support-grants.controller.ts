import { IncomingMessage } from 'node:http';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import type { PermissionKey } from '../access/permissions';
import { RequirePermission } from '../access/require-permission.decorator';
import { normaliseEmail } from '../auth/email-key';
import { MEMBER_SESSION_REQUIRED, MemberSessionGuard } from '../auth/member-session.guard';
import { getSignedIn } from '../auth/signed-in';
import { ApiError, ErrorResponse } from '../http/error-response';
import { parseSupportGrantId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { CreateSupportGrantRequest, SupportGrantParams } from './support-grant.request';
import { SupportGrantListResponse, SupportGrantResponse } from './support-grant.response';
import { SupportGrantService, type SupportGrantView } from './support-grant.service';

const MANAGE_INSTITUTION: PermissionKey = 'platform.institution.manage';
const OPERATOR_NOT_FOUND = new ErrorResponse({
  error: 'operator_not_found',
  message: 'No active operator account has this email.',
  fields: { operatorEmail: 'operatorEmail must be the email of an active operator account' },
});
const NOT_FOUND = new ErrorResponse({
  error: 'not_found',
  message: 'No such support grant at this institution.',
});
const MEMBERS_ONLY = `${MEMBER_SESSION_REQUIRED.error}: ${MEMBER_SESSION_REQUIRED.message}`;

function grantResponse(grant: SupportGrantView): SupportGrantResponse {
  return new SupportGrantResponse({
    id: grant.id,
    operatorEmail: grant.operatorEmail,
    createdAt: grant.createdAt.toISOString(),
    expiresAt: grant.expiresAt.toISOString(),
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    status: grant.status,
  });
}

/**
 * The institution's support grants: who of the operator staff may enter its data, and until when. Every route needs
 * platform.institution.manage institution-wide, which an operator under a grant never holds, and a member's session
 * besides (MemberSessionGuard, listed above RequirePermission so it runs after it): an operator never gives, lists or
 * revokes a grant. Nothing is deleted: DELETE revokes and keeps the row.
 */
@Controller('support-grants')
export class SupportGrantsController {
  constructor(private readonly grants: SupportGrantService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(MemberSessionGuard)
  @RequirePermission(MANAGE_INSTITUTION)
  @ApiCreatedResponse({ type: SupportGrantResponse })
  @ApiBadRequestResponse({
    type: ErrorResponse,
    description:
      'validation_failed: hours is not a whole number from 1 to 72, or the email is not valid. operator_not_found: no active operator account has the email.',
  })
  @ApiForbiddenResponse({ type: ErrorResponse, description: MEMBERS_ONLY })
  async give(
    @Req() req: IncomingMessage,
    @Body() body: CreateSupportGrantRequest,
  ): Promise<SupportGrantResponse> {
    const { standing } = getSignedIn(req);
    if (standing.kind !== 'member') {
      // MemberSessionGuard has already refused any other session.
      throw new ApiError(HttpStatus.FORBIDDEN, MEMBER_SESSION_REQUIRED);
    }
    const grant = await this.grants.give(getContext(req), {
      approvedBy: standing.membershipId,
      operatorEmail: normaliseEmail(body.operatorEmail),
      hours: body.hours,
    });
    if (grant === null) {
      throw new ApiError(HttpStatus.BAD_REQUEST, OPERATOR_NOT_FOUND);
    }
    return grantResponse(grant);
  }

  @Get()
  @UseGuards(MemberSessionGuard)
  @RequirePermission(MANAGE_INSTITUTION)
  @ApiOkResponse({
    type: SupportGrantListResponse,
    description: "The institution's grants, newest first, each with its status now.",
  })
  @ApiForbiddenResponse({ type: ErrorResponse, description: MEMBERS_ONLY })
  async list(@Req() req: IncomingMessage): Promise<SupportGrantListResponse> {
    const grants = await this.grants.list(getContext(req));
    return new SupportGrantListResponse({ grants: grants.map(grantResponse) });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(MemberSessionGuard)
  @RequirePermission(MANAGE_INSTITUTION)
  @ApiNoContentResponse({
    description:
      'Revoked now, or already revoked: the same answer. Any session under the grant is refused from its next request.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'The id is not a UUID.' })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: "No such grant at this institution: unknown, or another school's.",
  })
  @ApiForbiddenResponse({ type: ErrorResponse, description: MEMBERS_ONLY })
  async revoke(@Req() req: IncomingMessage, @Param() params: SupportGrantParams): Promise<void> {
    if (!(await this.grants.revoke(getContext(req), parseSupportGrantId(params.id)))) {
      throw new ApiError(HttpStatus.NOT_FOUND, NOT_FOUND);
    }
  }
}
