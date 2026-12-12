import { Transform } from 'class-transformer';
import { buildMessage, ValidateBy } from 'class-validator';
import { isDisplayName } from '../http/display-name';
import {
  CHOICE_DATA_TYPES,
  isFieldKey,
  MAX_LABEL_LENGTH,
  MAX_OPTION_VALUE_LENGTH,
  MAX_OPTIONS,
  RESERVED_FIELD_KEYS,
} from './field-types';

const OPTION_PROPERTIES = ['label', 'value'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when value is one option: exactly a value and a label, both display names within their bounds. */
function isOption(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).sort().join() === OPTION_PROPERTIES.join() &&
    isDisplayName(value['value'], MAX_OPTION_VALUE_LENGTH) &&
    isDisplayName(value['label'], MAX_LABEL_LENGTH)
  );
}

/** True when value is a non-empty list of options with no value twice. */
export function isOptionList(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OPTIONS) {
    return false;
  }
  const options: readonly unknown[] = value;
  if (!options.every(isOption)) {
    return false;
  }
  const values = options.map((option) => (isPlainObject(option) ? option['value'] : undefined));
  return new Set(values).size === values.length;
}

/** True when the data type is one of the two whose values are picked from options. */
export function isChoiceType(dataType: unknown): boolean {
  return typeof dataType === 'string' && CHOICE_DATA_TYPES.some((choice) => choice === dataType);
}

/** Request validation: the property is a field key (see isFieldKey). */
export function IsFieldKey(): PropertyDecorator {
  return ValidateBy({
    name: 'isFieldKey',
    validator: {
      validate: (value: unknown): boolean => isFieldKey(value),
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property must be lowercase letters, digits and underscores, starting with a letter, at most 63 characters, and not a reserved name (${RESERVED_FIELD_KEYS.join(', ')})`,
      ),
    },
  });
}

/**
 * Request validation: the property is a non-empty list of unique options, each a value and a label. On a create request
 * it is needed for the two choice types and refused for the others.
 */
export function IsOptions(forDataType?: (request: object) => unknown): PropertyDecorator {
  return ValidateBy({
    name: 'isOptions',
    validator: {
      validate: (value: unknown, args): boolean => {
        if (forDataType === undefined || args === undefined) {
          return isOptionList(value);
        }
        return isChoiceType(forDataType(args.object))
          ? isOptionList(value)
          : value === undefined || value === null;
      },
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property must be a list of 1 to ${String(MAX_OPTIONS)} options with distinct values, each { value, label }, for a choice or multi_choice field, and absent for any other`,
      ),
    },
  });
}

/** Request transformation: the values and labels of options are normalised to NFC, like every name. */
export function NormalizeOptions(): PropertyDecorator {
  return Transform(({ value }: { readonly value: unknown }) => {
    if (!Array.isArray(value)) {
      return value;
    }
    const options: readonly unknown[] = value;
    return options.map((option) => {
      if (!isPlainObject(option)) {
        return option;
      }
      return Object.fromEntries(
        Object.entries(option).map(([name, text]) => [
          name,
          typeof text === 'string' ? text.normalize('NFC') : text,
        ]),
      );
    });
  });
}
