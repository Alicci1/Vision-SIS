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
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/require-permission.decorator';
import { ApiError, ErrorResponse } from '../http/error-response';
import { parseCustomFieldId } from '../ids';
import { getContext } from '../tenancy/request-context';
import { CustomFieldDefinitions, type DefinitionOutcome } from './custom-field-definition.service';
import {
  CustomFieldListResponse,
  CustomFieldResponse,
  FieldOptionResponse,
} from './custom-field.response';
import { CreateCustomFieldRequest } from './create-custom-field.request';
import {
  CUSTOM_FIELD_ENTITIES,
  FIELD_DATA_TYPES,
  type FieldDataType,
  type StoredDefinition,
} from './field-types';
import { CustomFieldParams, ListCustomFieldsRequest } from './list-custom-fields.request';
import { UpdateCustomFieldRequest } from './update-custom-field.request';
import { invalidProperties } from './validation-error';

const MANAGE_CUSTOM_FIELDS = 'platform.custom_field.manage';
const INVALID = 'The request or the id is not valid.';
const NOT_FOUND =
  "No live custom field with this id at this institution: archived, unknown or another school's.";
const KEY_TAKEN =
  'custom_field_key_taken: the institution already used the key for this entity type, archived or not.';

function definitionResponse(definition: StoredDefinition): CustomFieldResponse {
  return new CustomFieldResponse({
    id: definition.id,
    entityType: definition.entityType,
    key: definition.key,
    label: definition.label,
    dataType: definition.dataType,
    options:
      definition.options === null
        ? null
        : definition.options.map((option) => new FieldOptionResponse(option)),
    required: definition.required,
    sensitive: definition.sensitive,
  });
}

/** The value of the outcome. Throws the refusal's API error when it was refused. */
function valueOf<T>(outcome: DefinitionOutcome<T>): T {
  if (outcome.ok) {
    return outcome.value;
  }
  switch (outcome.refusal) {
    case 'not_found':
      // An id of another school is answered exactly like an unknown one.
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        new ErrorResponse({
          error: 'not_found',
          message: 'No such custom field at this institution.',
        }),
      );
    case 'key_taken':
      throw new ApiError(
        HttpStatus.CONFLICT,
        new ErrorResponse({
          error: 'custom_field_key_taken',
          message: 'The institution already used this key for this entity type.',
          fields: { key: 'key is taken, or was used by an archived field, which keeps its key' },
        }),
      );
    case 'options_not_for_type':
      throw invalidProperties('The request is not valid.', {
        options: 'only a choice or multi_choice field has options',
      });
    default: {
      const unknown: never = outcome.refusal;
      throw new Error(`Unknown custom field refusal: ${String(unknown)}`);
    }
  }
}

/** The data type as the union, from the request's validated string. */
function dataTypeOf(value: string): FieldDataType {
  const found = FIELD_DATA_TYPES.find((type) => type === value);
  if (found === undefined) {
    throw new Error('An unknown data type passed validation');
  }
  return found;
}

function entityOf(value: string): (typeof CUSTOM_FIELD_ENTITIES)[number] {
  const found = CUSTOM_FIELD_ENTITIES.find((entity) => entity === value);
  if (found === undefined) {
    throw new Error('An unknown entity type passed validation');
  }
  return found;
}

/**
 * The institution's custom field definitions. Every route needs platform.custom_field.manage institution-wide. Nothing
 * is deleted: there is no DELETE route, and a key, once used, is never reused.
 */
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(private readonly definitions: CustomFieldDefinitions) {}

  @Get()
  @RequirePermission(MANAGE_CUSTOM_FIELDS)
  @ApiOkResponse({
    type: CustomFieldListResponse,
    description: 'The live definitions of the entity type, in code-point order of key.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  async list(
    @Req() req: IncomingMessage,
    @Query() query: ListCustomFieldsRequest,
  ): Promise<CustomFieldListResponse> {
    const found = await this.definitions.list(getContext(req), query.entityType);
    return new CustomFieldListResponse({ definitions: found.map(definitionResponse) });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission(MANAGE_CUSTOM_FIELDS)
  @ApiCreatedResponse({ type: CustomFieldResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiConflictResponse({ type: ErrorResponse, description: KEY_TAKEN })
  async create(
    @Req() req: IncomingMessage,
    @Body() body: CreateCustomFieldRequest,
  ): Promise<CustomFieldResponse> {
    const outcome = await this.definitions.create(getContext(req), {
      entityType: entityOf(body.entityType),
      key: body.key,
      label: body.label,
      dataType: dataTypeOf(body.dataType),
      options: body.options ?? null,
      required: body.required,
      sensitive: body.sensitive,
    });
    return definitionResponse(valueOf(outcome));
  }

  @Patch(':id')
  @RequirePermission(MANAGE_CUSTOM_FIELDS)
  @ApiOkResponse({ type: CustomFieldResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  async update(
    @Req() req: IncomingMessage,
    @Param() params: CustomFieldParams,
    @Body() body: UpdateCustomFieldRequest,
  ): Promise<CustomFieldResponse> {
    const outcome = await this.definitions.update(getContext(req), parseCustomFieldId(params.id), {
      label: body.label,
      required: body.required,
      options: body.options,
    });
    return definitionResponse(valueOf(outcome));
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(MANAGE_CUSTOM_FIELDS)
  @ApiNoContentResponse({
    description:
      'Archived: records can no longer be given values for the field. Stored values and the key are kept.',
  })
  @ApiBadRequestResponse({ type: ErrorResponse, description: INVALID })
  @ApiNotFoundResponse({ type: ErrorResponse, description: NOT_FOUND })
  async archive(@Req() req: IncomingMessage, @Param() params: CustomFieldParams): Promise<void> {
    valueOf(await this.definitions.archive(getContext(req), parseCustomFieldId(params.id)));
  }
}
