import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, buildMessage, IsArray, IsIn, ValidateBy } from 'class-validator';
import { PERMISSIONS } from './permissions';

/** The longest role name, in characters. The database checks the same bound. */
export const MAX_ROLE_NAME_LENGTH = 100;
/** Bounds the work one request can ask for. Repeated keys count once, so this is far above any real list. */
export const MAX_PERMISSIONS_IN_REQUEST = 100;

// A name is shown in lists, menus and audit history. None of these belongs in one: a control character (C0, DEL or
// C1); a format character (Cf: zero-width spaces and joiners, direction overrides), which changes how text around it
// looks without showing itself; a lone surrogate, which is not text and would be stored as U+FFFD.
const CONTROL_CHARACTER = /\p{Cc}/u;
const FORMAT_CHARACTER = /\p{Cf}/u;
// With the u flag a surrogate pair reads as one code point, so only a lone surrogate is in the category Cs.
const LONE_SURROGATE = /\p{Cs}/u;
// A character that shows: a letter, mark, number, punctuation or symbol...
const VISIBLE = /[\p{L}\p{M}\p{N}\p{P}\p{S}]/u;
// ...unless it draws nothing although its category says otherwise: the Hangul fillers and other default-ignorable
// characters, and the braille blank.
const DRAWS_NOTHING = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * True when value is a role name: 1 to 100 characters with at least one that shows, no surrounding space, and no
 * control or format character or lone surrogate. Checked after normalisation to NFC (NormalizeToNfc).
 */
function isRoleName(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    !CONTROL_CHARACTER.test(value) &&
    !FORMAT_CHARACTER.test(value) &&
    !LONE_SURROGATE.test(value) &&
    VISIBLE.test(value.replace(DRAWS_NOTHING, '')) &&
    // Counted in code points, as the database's char_length counts them.
    Array.from(value).length <= MAX_ROLE_NAME_LENGTH
  );
}

/**
 * Request transformation: a string property is normalised to NFC before it is validated, so a name typed with composed
 * or decomposed accents is one name, stored and compared in one form. Anything else is left for validation to refuse.
 */
export function NormalizeToNfc(): PropertyDecorator {
  return Transform(({ value }: { readonly value: unknown }) =>
    typeof value === 'string' ? value.normalize('NFC') : value,
  );
}

/** Request validation: the property is a role name. */
export function IsRoleName(): PropertyDecorator {
  return ValidateBy({
    name: 'isRoleName',
    validator: {
      validate: isRoleName,
      defaultMessage: buildMessage(
        (eachPrefix) =>
          `${eachPrefix}$property must be 1 to ${String(MAX_ROLE_NAME_LENGTH)} characters with at least one that shows, no surrounding spaces, and no control or format characters or lone surrogates`,
      ),
    },
  });
}

/** Request validation: the property is a list of permission keys the API defines. */
export function IsPermissionKeyList(): PropertyDecorator {
  return applyDecorators(
    IsArray(),
    ArrayMaxSize(MAX_PERMISSIONS_IN_REQUEST),
    IsIn(PERMISSIONS, {
      each: true,
      message: 'each value in $property must be a permission key the API defines',
    }),
  );
}
