import type { CustomFieldId } from '../ids';

/**
 * The records that carry custom values, each with a custom_values column. A later phase that adds one extends this list
 * and the check on platform.custom_field_definition.entity_type (0014) together.
 */
export const CUSTOM_FIELD_ENTITIES = ['campus'] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

/** How a field's values are written. The database checks the same list. */
export const FIELD_DATA_TYPES = [
  'text',
  'long_text',
  'number',
  'date',
  'boolean',
  'choice',
  'multi_choice',
] as const;
export type FieldDataType = (typeof FIELD_DATA_TYPES)[number];

/** The data types whose values are picked from the field's options. Only these have options. */
export const CHOICE_DATA_TYPES: readonly FieldDataType[] = ['choice', 'multi_choice'];

/** Why a value was refused. One per key. */
export const FIELD_REASONS = ['unknown_field', 'required', 'wrong_type', 'not_an_option'] as const;
export type FieldReason = (typeof FIELD_REASONS)[number];

/** A field's key: lowercase words joined by underscores, at most 63 characters. The database checks the same. */
export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * Names of members of Object.prototype, which no key may be. Frameworks strip or skip keys like these in request bodies,
 * so a field with one could never be given a value. The database refuses the same list (0014).
 */
export const RESERVED_FIELD_KEYS = [
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
] as const;

/** True when value is a field key: in the key format, and not a reserved name. */
export function isFieldKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    FIELD_KEY_PATTERN.test(value) &&
    !RESERVED_FIELD_KEYS.some((reserved) => reserved === value)
  );
}
/** The longest label, in characters. The database checks the same bound. */
export const MAX_LABEL_LENGTH = 200;
/** The longest value of an option, in characters. */
export const MAX_OPTION_VALUE_LENGTH = 100;
/** The most options one field may offer. */
export const MAX_OPTIONS = 100;

/** One choice of a choice field. */
export interface FieldOption {
  readonly value: string;
  readonly label: string;
}

/** What the value rules need to know about a field. */
export interface FieldDefinition {
  readonly key: string;
  readonly dataType: FieldDataType;
  /** The choices of a choice or multi_choice field, null for any other. */
  readonly options: readonly FieldOption[] | null;
  readonly required: boolean;
  readonly sensitive: boolean;
}

/** A definition as stored. */
export interface StoredDefinition extends FieldDefinition {
  readonly id: CustomFieldId;
  readonly entityType: CustomFieldEntity;
  readonly label: string;
  readonly archived: boolean;
}
