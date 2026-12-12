import { Transform } from 'class-transformer';

// Nest's validation pipe deletes the keys __proto__, constructor and prototype from every object of a request before
// it validates, and class-transformer then skips the keys that name members of Object.prototype (toString, valueOf...).
// That protects request classes, but it silently drops such keys from a free-form record, such as custom values, whose
// keys the client chooses: a key that is dropped can never be refused. So the pipe keeps a copy of each record at the
// top of a request value, every own key included, before it strips anything, and RawRecord reads the copy back.
const rawRecords = new WeakMap<object, ReadonlyMap<string, Readonly<Record<string, unknown>>>>();

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The record's own entries, every key kept, in an object with no prototype, so that no key means anything to it. */
function withoutPrototype(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const copy = Object.fromEntries(Object.entries(record));
  Object.setPrototypeOf(copy, null);
  return copy;
}

/**
 * Keeps a copy of each record held at the top of a request value, as the JSON gave it. Called by the validation pipe
 * before the prototype keys are stripped. The copies are dropped with the value.
 */
export function keepRawRecords(value: unknown): void {
  if (!isRecord(value)) {
    return;
  }
  const records = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [key, item] of Object.entries(value)) {
    if (isRecord(item)) {
      records.set(key, withoutPrototype(item));
    }
  }
  if (records.size > 0) {
    rawRecords.set(value, records);
  }
}

/**
 * Request transformation: a free-form record at the top of the request, such as custom values, read with every key the
 * JSON gave it, into an object with no prototype, so that whoever reads it refuses an unexpected key instead of never
 * seeing it. Anything that is not a record is left for validation to refuse.
 */
export function RawRecord(): PropertyDecorator {
  return Transform(
    ({
      obj,
      key,
      value,
    }: {
      readonly obj: unknown;
      readonly key: string;
      readonly value: unknown;
    }) => (isRecord(obj) ? (rawRecords.get(obj)?.get(key) ?? value) : value),
  );
}
