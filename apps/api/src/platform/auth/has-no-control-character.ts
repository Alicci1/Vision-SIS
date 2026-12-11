import { buildMessage, ValidateBy } from 'class-validator';
import { hasControlCharacter } from './email-key';

/**
 * Request validation: refuses an email with a control character, a NUL above all, inside the whitespace the sign-in
 * trims, before it can reach the database.
 */
export function HasNoControlCharacter(): PropertyDecorator {
  return ValidateBy({
    name: 'hasNoControlCharacter',
    validator: {
      validate: (value: unknown): boolean =>
        typeof value === 'string' && !hasControlCharacter(value),
      defaultMessage: buildMessage(
        (eachPrefix) => `${eachPrefix}$property must not contain a control character`,
      ),
    },
  });
}
