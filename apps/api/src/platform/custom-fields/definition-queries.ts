import { z } from 'zod';
import type { Tx } from '../db/types';
import { parseCustomFieldId, type InstitutionId } from '../ids';
import { CUSTOM_FIELD_ENTITIES, FIELD_DATA_TYPES, type StoredDefinition } from './field-types';

/** The name of the constraint that keeps a key unique within an institution and entity type, archived ones too (0014). */
export const KEY_UNIQUE = 'custom_field_definition_key_unique';

/** The columns of a definition that the API reads. */
export const DEFINITION_COLUMNS = [
  'id',
  'entity_type',
  'key',
  'label',
  'data_type',
  'options',
  'required',
  'sensitive',
  'archived_at',
] as const;

// The options column is JSON: parsed on read, as every JSON column is.
const optionsSchema = z.array(z.strictObject({ value: z.string(), label: z.string() })).nullable();
const rowSchema = z.object({
  id: z.string(),
  entity_type: z.enum(CUSTOM_FIELD_ENTITIES),
  key: z.string(),
  label: z.string(),
  data_type: z.enum(FIELD_DATA_TYPES),
  options: optionsSchema,
  required: z.boolean(),
  sensitive: z.boolean(),
  archived_at: z.date().nullable(),
});

/** The definition a row of platform.custom_field_definition holds. Throws when the row is not one the API wrote. */
export function parseDefinition(row: unknown): StoredDefinition {
  const parsed = rowSchema.parse(row);
  return {
    id: parseCustomFieldId(parsed.id),
    entityType: parsed.entity_type,
    key: parsed.key,
    label: parsed.label,
    dataType: parsed.data_type,
    options: parsed.options,
    required: parsed.required,
    sensitive: parsed.sensitive,
    archived: parsed.archived_at !== null,
  };
}

/** Which definitions to load: of one entity type at one institution, the live ones or all of them. */
export interface DefinitionScope {
  readonly institutionId: InstitutionId;
  readonly entityType: string;
  readonly scope: 'live' | 'all';
}

/**
 * The definitions of the entity type at the institution, in code-point order of key: the live ones, or with the archived
 * ones too. An entity type that has no definitions gives none.
 */
export async function loadDefinitions(
  trx: Tx,
  { institutionId, entityType, scope }: DefinitionScope,
): Promise<StoredDefinition[]> {
  let query = trx
    .selectFrom('platform.custom_field_definition')
    .select(DEFINITION_COLUMNS)
    .where('institution_id', '=', institutionId)
    .where('entity_type', '=', entityType);
  if (scope === 'live') {
    query = query.where('archived_at', 'is', null);
  }
  const rows = await query.execute();
  return rows.map(parseDefinition).sort((a, b) => Number(a.key > b.key) - Number(a.key < b.key));
}
