import type { FieldDefinition, FieldReason } from './field-types';
import { ValidationError } from './validation-error';

/** The longest text value, in code points. */
export const MAX_TEXT_LENGTH = 500;
/** The longest long_text value, in code points. */
export const MAX_LONG_TEXT_LENGTH = 10_000;

// A lone surrogate is not text: UTF-8 would store it as U+FFFD. With the u flag a pair reads as one code point.
const LONE_SURROGATE = /\p{Cs}/u;
const CONTROL_CHARACTER = /\p{Cc}/u;
// A control character that is not a newline or a tab.
const CONTROL_BESIDES_LAYOUT = /[^\P{Cc}\n\t]/u;
// A format character (zero-width spaces and joiners, direction overrides) changes how the text around it looks without
// showing itself. Names refuse them too.
const FORMAT_CHARACTER = /\p{Cf}/u;
// Pasted and imported lines often end in CRLF: a long text stores each as LF.
const CRLF = /\r\n/g;
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const FIRST_YEAR = 1;

/**
 * The text in Unicode NFC, or undefined when it is not a text value: well formed, without control or format characters,
 * at most maxLength code points. A long text may hold newlines and tabs, and its CRLF line breaks become LF.
 */
export function cleanText(
  raw: unknown,
  maxLength: number,
  allowLayout: boolean,
): string | undefined {
  if (typeof raw !== 'string' || LONE_SURROGATE.test(raw)) {
    return undefined;
  }
  const text = (allowLayout ? raw.replace(CRLF, '\n') : raw).normalize('NFC');
  const control = allowLayout ? CONTROL_BESIDES_LAYOUT : CONTROL_CHARACTER;
  // A code point is at most two code units, so a longer string cannot fit: no need to count it.
  if (
    control.test(text) ||
    FORMAT_CHARACTER.test(text) ||
    text.length > maxLength * 2 ||
    Array.from(text).length > maxLength
  ) {
    return undefined;
  }
  return text;
}

/** True when text is a real calendar date written YYYY-MM-DD, from year 1. */
export function isCalendarDate(text: string): boolean {
  const match = DATE_TEXT.exec(text);
  const [, yearText, monthText, dayText] = match ?? [];
  if (yearText === undefined || monthText === undefined || dayText === undefined) {
    return false;
  }
  const [year, month, day] = [Number(yearText), Number(monthText), Number(dayText)];
  const date = new Date(0);
  // setUTCFullYear, unlike Date.UTC, reads a year below 100 as itself.
  date.setUTCFullYear(year, month - 1, day);
  return (
    year >= FIRST_YEAR &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** The outcome of reading one value: it is clean, it is no value, or it is refused. */
export type Cleaned =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'empty' }
  | { readonly kind: 'refused'; readonly reason: FieldReason };

const EMPTY: Cleaned = { kind: 'empty' };
/** A value refused for not being of its field's data type. */
export const WRONG_TYPE: Cleaned = { kind: 'refused', reason: 'wrong_type' };
const NOT_AN_OPTION: Cleaned = { kind: 'refused', reason: 'not_an_option' };

/** A clean value. */
export function value(clean: unknown): Cleaned {
  return { kind: 'value', value: clean };
}

function textValue(raw: unknown, maxLength: number, allowLayout: boolean): Cleaned {
  const text = cleanText(raw, maxLength, allowLayout);
  return text === undefined ? WRONG_TYPE : value(text);
}

function choiceValue(definition: FieldDefinition, raw: unknown): Cleaned {
  const allowed = new Set((definition.options ?? []).map((option) => option.value));
  if (definition.dataType === 'choice') {
    if (typeof raw !== 'string') {
      return WRONG_TYPE;
    }
    const choice = raw.normalize('NFC');
    return allowed.has(choice) ? value(choice) : NOT_AN_OPTION;
  }
  if (!Array.isArray(raw)) {
    return WRONG_TYPE;
  }
  const picked: string[] = [];
  const items: readonly unknown[] = raw;
  for (const item of items) {
    if (typeof item !== 'string') {
      return WRONG_TYPE;
    }
    picked.push(item.normalize('NFC'));
  }
  if (new Set(picked).size !== picked.length) {
    return WRONG_TYPE;
  }
  return picked.every((item) => allowed.has(item)) ? value(picked) : NOT_AN_OPTION;
}

/** Whether raw counts as no value for a required field: missing, null, an empty string or an empty list. */
function isEmpty(raw: unknown): boolean {
  return (
    raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)
  );
}

/** One value read against its field: missing, null, and for a required field an empty string or list, are no value. */
export function cleanOne(definition: FieldDefinition, raw: unknown): Cleaned {
  if (raw === undefined || raw === null || (definition.required && isEmpty(raw))) {
    return EMPTY;
  }
  switch (definition.dataType) {
    case 'text':
      return textValue(raw, MAX_TEXT_LENGTH, false);
    case 'long_text':
      return textValue(raw, MAX_LONG_TEXT_LENGTH, true);
    // A JSON number is a double: fine for counts and measures, never for money (see Money).
    case 'number':
      return typeof raw === 'number' && Number.isFinite(raw) ? value(raw) : WRONG_TYPE;
    case 'date':
      return typeof raw === 'string' && isCalendarDate(raw) ? value(raw) : WRONG_TYPE;
    case 'boolean':
      return typeof raw === 'boolean' ? value(raw) : WRONG_TYPE;
    case 'choice':
    case 'multi_choice':
      return choiceValue(definition, raw);
    default: {
      const unknown: never = definition.dataType;
      throw new Error(`Unknown data type: ${String(unknown)}`);
    }
  }
}

/**
 * The values cleaned against the definitions, which are the live ones of one entity type: text in NFC, and a field
 * with no value left out. Throws ValidationError, with every refused key and one reason each, when any value is
 * refused: a key without a definition is unknown_field, a required field with no value is required, a value of the
 * wrong shape is wrong_type, and a choice outside the field's options is not_an_option.
 */
export function cleanValues(
  definitions: readonly FieldDefinition[],
  values: Readonly<Record<string, unknown>>,
  pathPrefix = '',
): Record<string, unknown> {
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  const reasons = new Map<string, FieldReason>();
  const cleaned = new Map<string, unknown>();
  for (const [key, raw] of Object.entries(values)) {
    const definition = byKey.get(key);
    if (definition === undefined) {
      reasons.set(key, 'unknown_field');
      continue;
    }
    const outcome = cleanOne(definition, raw);
    if (outcome.kind === 'value') {
      cleaned.set(key, outcome.value);
    } else if (outcome.kind === 'refused') {
      reasons.set(key, outcome.reason);
    }
  }
  for (const definition of definitions) {
    if (definition.required && !cleaned.has(definition.key) && !reasons.has(definition.key)) {
      reasons.set(definition.key, 'required');
    }
  }
  if (reasons.size > 0) {
    throw new ValidationError(Object.fromEntries(reasons), pathPrefix);
  }
  return Object.fromEntries(cleaned);
}
