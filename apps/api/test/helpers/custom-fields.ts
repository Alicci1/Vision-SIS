import type { Test } from 'supertest';
import { z } from 'zod';
import { Crypto } from '../../src/platform/crypto/crypto.service';
import type { FieldDataType } from '../../src/platform/custom-fields/field-types';
import { bodyOf } from './app';
import type { Api, AuthFixture } from './auth';
import { query } from './db';
import { ctxFor, type TestInstitution } from './tenancy';

export const CUSTOM_FIELDS_PATH = '/api/v1/custom-fields';
export const CAMPUSES_PATH = '/api/v1/campuses';

export const definitionSchema = z.strictObject({
  id: z.uuid(),
  entityType: z.string(),
  key: z.string(),
  label: z.string(),
  dataType: z.string(),
  options: z.array(z.strictObject({ value: z.string(), label: z.string() })).nullable(),
  required: z.boolean(),
  sensitive: z.boolean(),
});
export type DefinitionBody = z.infer<typeof definitionSchema>;
export const definitionListSchema = z.strictObject({ definitions: z.array(definitionSchema) });

export const campusSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  timeZone: z.string(),
  customValues: z.record(z.string(), z.unknown()),
});
export type CampusBody = z.infer<typeof campusSchema>;
export const campusListSchema = z.strictObject({ campuses: z.array(campusSchema) });

export interface OptionInput {
  readonly value: string;
  readonly label: string;
}

/** A definition written directly in the database, as the app role. */
export interface FieldInput {
  readonly key: string;
  readonly dataType: FieldDataType;
  readonly label?: string;
  readonly options?: readonly OptionInput[];
  readonly required?: boolean;
  readonly sensitive?: boolean;
  readonly archived?: boolean;
}

/** The options of a choice field, one option per value, each labelled with its value in capitals. */
export function optionsOf(...values: string[]): OptionInput[] {
  return values.map((value) => ({ value, label: value.toUpperCase() }));
}

/** Creates a campus definition in the institution's transaction and returns its id. */
export async function defineField(
  fx: AuthFixture,
  institution: TestInstitution,
  input: FieldInput,
): Promise<string> {
  return fx.tenantDb.run(ctxFor(institution), async (trx) => {
    const row = await trx
      .insertInto('platform.custom_field_definition')
      .values({
        institution_id: institution.id,
        entity_type: 'campus',
        key: input.key,
        label: input.label ?? `Field ${input.key}`,
        data_type: input.dataType,
        options: input.options === undefined ? null : JSON.stringify(input.options),
        required: input.required ?? false,
        sensitive: input.sensitive ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (input.archived === true) {
      await trx
        .updateTable('platform.custom_field_definition')
        .set({ archived_at: new Date() })
        .where('id', '=', row.id)
        .execute();
    }
    return row.id;
  });
}

/** The definition routes, sent at one address with one session. */
export interface FieldApi {
  list(entityType?: string): Test;
  create(body: object): Test;
  update(id: string, body: object): Test;
  archive(id: string): Test;
}

export function fieldApi(api: Api, host: string, cookie: string): FieldApi {
  const at = (test: Test): Test => test.set('Host', host).set('Cookie', cookie);
  return {
    list: (entityType = 'campus') => at(api.get(`${CUSTOM_FIELDS_PATH}?entityType=${entityType}`)),
    create: (body) => at(api.post(CUSTOM_FIELDS_PATH)).send(body),
    update: (id, body) => at(api.patch(`${CUSTOM_FIELDS_PATH}/${id}`)).send(body),
    archive: (id) => at(api.post(`${CUSTOM_FIELDS_PATH}/${id}/archive`)),
  };
}

/** The campus routes, sent at one address with one session. */
export interface CampusApi {
  list(query?: string): Test;
  get(id: string): Test;
  create(body: object): Test;
  update(id: string, body: object): Test;
  archive(id: string): Test;
}

export function campusApi(api: Api, host: string, cookie: string): CampusApi {
  const at = (test: Test): Test => test.set('Host', host).set('Cookie', cookie);
  return {
    list: (query = '') => at(api.get(`${CAMPUSES_PATH}${query}`)),
    get: (id) => at(api.get(`${CAMPUSES_PATH}/${id}`)),
    create: (body) => at(api.post(CAMPUSES_PATH)).send(body),
    update: (id, body) => at(api.patch(`${CAMPUSES_PATH}/${id}`)).send(body),
    archive: (id) => at(api.post(`${CAMPUSES_PATH}/${id}/archive`)),
  };
}

export function definitionOf(response: { readonly body: unknown }): DefinitionBody {
  return definitionSchema.parse(bodyOf(response));
}

export function campusOf(response: { readonly body: unknown }): CampusBody {
  return campusSchema.parse(bodyOf(response));
}

export function campusesOf(response: { readonly body: unknown }): CampusBody[] {
  return campusListSchema.parse(bodyOf(response)).campuses;
}

/** A valid new campus body, with the name and any custom values given. */
export function campusBody(name: string, customValues?: Record<string, unknown>): object {
  return { name, timeZone: 'America/Los_Angeles', ...(customValues ? { customValues } : {}) };
}

/** The stored custom values of a campus, read as the superuser. Sensitive and archived values included. */
export async function storedValues(fx: AuthFixture, id: string): Promise<Record<string, unknown>> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    'select custom_values as v from platform.campus where id = $1',
    [id],
  );
  return z.object({ v: z.record(z.string(), z.unknown()) }).parse(rows[0]).v;
}

/**
 * The value a stored sensitive value holds: decrypted with the school's own cipher and parsed. Tests only: nothing in
 * the API decrypts custom values in Phase 0. Throws DecryptionError when it is not the school's ciphertext.
 */
export async function openedValue(
  fx: AuthFixture,
  institution: TestInstitution,
  stored: unknown,
): Promise<unknown> {
  if (typeof stored !== 'string') {
    throw new Error('Expected a ciphertext');
  }
  const cipher = await fx.app.get(Crypto).forReading(institution.id);
  const parsed: unknown = JSON.parse(cipher.decrypt(stored));
  return parsed;
}
