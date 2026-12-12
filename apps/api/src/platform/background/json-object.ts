import { z } from 'zod';

const jsonObjectSchema = z.record(z.string(), z.json());

/** A JSON object: what an event's payload and a job's data hold. */
export type JsonObject = z.infer<typeof jsonObjectSchema>;

/**
 * The value as a JSON object, or null when it is not one: an array, a Date, undefined, NaN or any other value that JSON
 * would change or drop. Used on write and on read of payload and data columns.
 */
export function parseJsonObject(value: unknown): JsonObject | null {
  const result = jsonObjectSchema.safeParse(value);
  return result.success ? result.data : null;
}
