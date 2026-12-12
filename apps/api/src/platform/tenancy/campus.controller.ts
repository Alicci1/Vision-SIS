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
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/require-permission.decorator';
import { ApiError, ErrorResponse } from '../http/error-response';
import { parseCampusId } from '../ids';
import { CampusListResponse, CampusResponse } from './campus.response';
import {
  CampusParams,
  CreateCampusRequest,
  ListCampusesRequest,
  UpdateCampusRequest,
} from './campus.request';
import { CampusService, type CampusView } from './campus.service';
import { getContext } from './request-context';

const MANAGE_CAMPUSES = 'platform.campus.manage';
const INVALID =
  'The request or the id is not valid. Custom values refused are named customValues.<key> with a reason: unknown_field, required, wrong_type or not_an_option.';
const NOT_FOUND =
  "No live campus with this id at this institution: archived, unknown or another school's.";

function campusResponse(campus: CampusView): CampusResponse {
  return new CampusResponse({
    id: campus.id,
    name: campus.name,
    timeZone: campus.timeZone,
    customValues: campus.customValues,
  });
}

/** The 404 that answers an archived, unknown or other school's id alike. */
function notFound(): ApiError {
  return new ApiError(
    HttpStatus.NOT_FOUND,
    new ErrorResponse({ error: 'not_found', message: 'No such campus at this institution.' }),
  );
}

/** The campus, or the 404 when there is none. */
function found(campus: CampusView | null): CampusView {
  if (campus === null) {
    throw notFound();
  }
  return campus;
}

/**
 * The institution's campuses, each with the values of the institution's custom fields. Every route needs
 * platform.campus.manage institution-wide. Nothing is deleted: there is no DELETE route.
 */
@Controller('campuses')
export class CampusController {
  constructor(private readonly campuses: CampusService) {}

  @Get()
  @RequirePermission(MANAGE_CAMPUSES)
  @ApiOkResponse({
    type: CampusListResponse,
    description: 'The live campuses, in code-point order of name.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  async list(
    @Req() req: IncomingMessage,
    @Query() query: ListCampusesRequest,
  ): Promise<CampusListResponse> {
    const filter =
      query.customKey === undefined || query.customValue === undefined
        ? undefined
        : { key: query.customKey, text: query.customValue };
    const campuses = await this.campuses.list(getContext(req), filter);
    return new CampusListResponse({ campuses: campuses.map(campusResponse) });
  }

  @Get(':id')
  @RequirePermission(MANAGE_CAMPUSES)
  @ApiOkResponse({ type: CampusResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  async get(@Req() req: IncomingMessage, @Param() params: CampusParams): Promise<CampusResponse> {
    return campusResponse(
      found(await this.campuses.get(getContext(req), parseCampusId(params.id))),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(MANAGE_CAMPUSES)
  @ApiCreatedResponse({ type: CampusResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  async create(
    @Req() req: IncomingMessage,
    @Body() body: CreateCampusRequest,
  ): Promise<CampusResponse> {
    return campusResponse(
      await this.campuses.create(getContext(req), {
        name: body.name,
        timeZone: body.timeZone,
        customValues: body.customValues ?? {},
      }),
    );
  }

  @Patch(':id')
  @RequirePermission(MANAGE_CAMPUSES)
  @ApiOkResponse({ type: CampusResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  async update(
    @Req() req: IncomingMessage,
    @Param() params: CampusParams,
    @Body() body: UpdateCampusRequest,
  ): Promise<CampusResponse> {
    const campus = await this.campuses.update(getContext(req), parseCampusId(params.id), {
      name: body.name,
      timeZone: body.timeZone,
      customValues: body.customValues,
    });
    return campusResponse(found(campus));
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(MANAGE_CAMPUSES)
  @ApiNoContentResponse({ description: 'Archived. The row and its custom values are kept.' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  async archive(@Req() req: IncomingMessage, @Param() params: CampusParams): Promise<void> {
    const archived = await this.campuses.archive(getContext(req), parseCampusId(params.id));
    if (!archived) {
      throw notFound();
    }
  }
}
