import type { FieldDefinition } from './field-types';
import { cleanOne, value, WRONG_TYPE, type Cleaned } from './value-rules';

const NUMBER_TEXT = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * What custom_values must contain for a record to match the filter: the one value the text names, read as the field's
 * data type and cleaned by the rules of a write, in the form it is stored in. A number or a boolean is read from its
 * text first. A multi_choice field matches when it contains the option, so the text is read as a list of that one
 * option. Refused as a write would be: wrong_type, or not_an_option for a choice outside the field's options.
 */
export function filterValue(definition: FieldDefinition, text: string): Cleaned {
  // A filter looks for a value: an empty one is a value to look for, never "no value", even for a required field.
  const field: FieldDefinition = { ...definition, required: false };
  switch (definition.dataType) {
    case 'number': {
      const number = Number(text);
      return NUMBER_TEXT.test(text) && Number.isFinite(number) ? value(number) : WRONG_TYPE;
    }
    case 'boolean':
      return text === 'true' || text === 'false' ? value(text === 'true') : WRONG_TYPE;
    case 'multi_choice':
      return cleanOne(field, [text]);
    case 'text':
    case 'long_text':
    case 'date':
    case 'choice':
      return cleanOne(field, text);
    default: {
      const unknown: never = definition.dataType;
      throw new Error(`Unknown data type: ${String(unknown)}`);
    }
  }
}
