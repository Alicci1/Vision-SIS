import { Injectable } from '@nestjs/common';
import type { Updateable } from 'kysely';
import { Clock } from '../clock/clock';
import type { PlatformCustomFieldDefinition } from '../db/generated/db';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext } from '../db/types';
import { isUniqueViolation } from '../db/unique-violation';
import type { CustomFieldId } from '../ids';
import {
  DEFINITION_COLUMNS,
  KEY_UNIQUE,
  loadDefinitions,
  parseDefinition,
} from './definition-queries';
import {
  CHOICE_DATA_TYPES,
  type CustomFieldEntity,
  type FieldDataType,
  type FieldOption,
  type StoredDefinition,
} from './field-types';

/** A new definition. Its options are present exactly for the two choice types: the request was validated for that. */
export interface NewDefinition {
  readonly entityType: CustomFieldEntity;
  readonly key: string;
  readonly label: string;
  readonly dataType: FieldDataType;
  readonly options: readonly FieldOption[] | null;
  readonly required: boolean;
  readonly sensitive: boolean;
}

/** A change to a definition. What is absent stays. Whether it is sensitive never changes. */
export interface DefinitionChanges {
  readonly label?: string;
  readonly required?: boolean;
  readonly options?: readonly FieldOption[];
}

/** Why a change to a definition was refused. */
export type DefinitionRefusal = 'not_found' | 'key_taken' | 'options_not_for_type';

/** What a call came to: its value, or why it was refused. */
export type DefinitionOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: DefinitionRefusal };

function done<T>(value: T): DefinitionOutcome<T> {
  return { ok: true, value };
}

function refused(refusal: DefinitionRefusal): DefinitionOutcome<never> {
  return { ok: false, refusal };
}

/** True when the options are the stored ones: the same values and labels in the same order. */
function sameOptions(
  options: readonly FieldOption[],
  stored: readonly FieldOption[] | null,
): boolean {
  const pairs = (list: readonly FieldOption[]): string =>
    JSON.stringify(list.map((option) => [option.value, option.label]));
  return stored !== null && pairs(options) === pairs(stored);
}

/**
 * The institution's custom field definitions: listed, created, changed and archived inside the context's institution,
 * recorded under its actor. Nothing is deleted, and a key is never reused: an archived definition keeps its key, so
 * values stored under it keep their meaning. An id that is archived, unknown or another school's is not_found.
 */
@Injectable()
export class CustomFieldDefinitions {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
  ) {}

  /** The live definitions of the entity type, in code-point order of key. */
  async list(ctx: RequestContext, entityType: string): Promise<StoredDefinition[]> {
    return this.tenantDb.run(ctx, (trx) =>
      loadDefinitions(trx, { institutionId: ctx.institutionId, entityType, scope: 'live' }),
    );
  }

  /** Creates the definition. Refused when the institution already used the key for the entity type, archived or not. */
  async create(
    ctx: RequestContext,
    input: NewDefinition,
  ): Promise<DefinitionOutcome<StoredDefinition>> {
    try {
      return await this.tenantDb.run(ctx, async (trx) => {
        const row = await trx
          .insertInto('platform.custom_field_definition')
          .values({
            institution_id: ctx.institutionId,
            entity_type: input.entityType,
            key: input.key,
            label: input.label,
            data_type: input.dataType,
            options: input.options === null ? null : JSON.stringify(input.options),
            required: input.required,
            sensitive: input.sensitive,
          })
          .returning(DEFINITION_COLUMNS)
          .executeTakeFirstOrThrow();
        return done(parseDefinition(row));
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error, KEY_UNIQUE)) {
        return refused('key_taken');
      }
      throw error;
    }
  }

  /** Changes the definition. Refused when it is not live, or when options are given to a field that has none. */
  async update(
    ctx: RequestContext,
    id: CustomFieldId,
    changes: DefinitionChanges,
  ): Promise<DefinitionOutcome<StoredDefinition>> {
    return this.tenantDb.run(ctx, async (trx) => {
      const current = await trx
        .selectFrom('platform.custom_field_definition')
        .select(DEFINITION_COLUMNS)
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) {
        return refused('not_found');
      }
      const definition = parseDefinition(current);
      if (changes.options !== undefined && !CHOICE_DATA_TYPES.includes(definition.dataType)) {
        return refused('options_not_for_type');
      }
      // Only what differs is written; nothing to change writes nothing, so the audit log records no empty change.
      const set: Updateable<PlatformCustomFieldDefinition> = {};
      if (changes.label !== undefined && changes.label !== definition.label) {
        set.label = changes.label;
      }
      if (changes.required !== undefined && changes.required !== definition.required) {
        set.required = changes.required;
      }
      if (changes.options !== undefined && !sameOptions(changes.options, definition.options)) {
        set.options = JSON.stringify(changes.options);
      }
      if (Object.keys(set).length === 0) {
        return done(definition);
      }
      const updated = await trx
        .updateTable('platform.custom_field_definition')
        .set(set)
        .where('id', '=', id)
        .returning(DEFINITION_COLUMNS)
        .executeTakeFirstOrThrow();
      return done(parseDefinition(updated));
    });
  }

  /** Archives the definition: no record may be given a value for it from now on. Stored values stay as they are. */
  async archive(ctx: RequestContext, id: CustomFieldId): Promise<DefinitionOutcome<null>> {
    return this.tenantDb.run(ctx, async (trx) => {
      const result = await trx
        .updateTable('platform.custom_field_definition')
        .set({ archived_at: this.clock.now() })
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n ? done(null) : refused('not_found');
    });
  }
}
