import { Transform } from 'class-transformer';
import { buildMessage, ValidateBy } from 'class-validator';
import { canonicalTimeZone } from './time-zone';

/**
 * Request transformation: an IANA time zone name is replaced by its canonical form (US/Pacific becomes
 * America/Los_Angeles), so one zone is stored under one name. Anything that is not a known zone is left for validation.
 */
export function CanonicalTimeZone(): PropertyDecorator {
  return Transform(({ value }: { readonly value: unknown }) =>
    typeof value === 'string' ? (canonicalTimeZone(value) ?? value) : value,
  );
}

/** Request validation: the property is an IANA time zone name, such as America/Los_Angeles. */
export function IsTimeZone(): PropertyDecorator {
  return ValidateBy({
    name: 'isTimeZone',
    validator: {
      validate: (value: unknown): boolean =>
        typeof value === 'string' && canonicalTimeZone(value) === value,
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property must be an IANA time zone name, such as America/Los_Angeles`,
      ),
    },
  });
}
