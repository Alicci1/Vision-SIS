import { buildMessage, ValidateBy } from 'class-validator';
import { isUuid } from '../ids';

/** Request validation: the property is a UUID exactly as the id parsers accept one, so a valid id always parses. */
export function IsUuid(): PropertyDecorator {
  return ValidateBy({
    name: 'isUuid',
    validator: {
      validate: (value: unknown): boolean => isUuid(value),
      defaultMessage: buildMessage((eachPrefix) => `${eachPrefix}$property must be a UUID`),
    },
  });
}
