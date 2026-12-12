// Keys named like the members of Object.prototype. None may be a field key, in the API or in the database, because
// frameworks strip or skip such keys in request bodies. Sent as custom values, each reaches validation as it was written
// and is refused as unknown_field, on create and on update, never accepted and silently dropped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RESERVED_FIELD_KEYS } from '../src/platform/custom-fields/field-types';
import { errorOf, errorSummary, signedInWith } from './helpers/access';
import { CCI_HOST, startAuthFixture, type AuthFixture } from './helpers/auth';
import {
  campusApi,
  campusBody,
  campusesOf,
  campusOf,
  defineField,
  definitionListSchema,
  fieldApi,
  storedValues,
  type CampusApi,
  type FieldApi,
} from './helpers/custom-fields';
import { bodyOf } from './helpers/app';

const PERMISSIONS = ['platform.campus.manage', 'platform.custom_field.manage'] as const;

/** Custom values with one value for each key given, built so that __proto__ is an own key, as JSON writes it. */
function valuesFor(keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, `value of ${key}`]));
}

/** What a refusal names for each key: unknown_field under customValues. */
function unknownFields(keys: readonly string[]): Record<string, string> {
  return Object.fromEntries(keys.map((key) => [`customValues.${key}`, 'unknown_field']));
}

describe('custom value keys named like members of Object.prototype', () => {
  let fx: AuthFixture;
  let campuses: CampusApi;
  let fields: FieldApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const member = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: PERMISSIONS,
    });
    campuses = campusApi(fx.api, CCI_HOST, member.cookie);
    fields = fieldApi(fx.api, CCI_HOST, member.cookie);
    await defineField(fx, fx.cci, { key: 'motto', dataType: 'text' });
  });

  afterAll(async () => {
    await fx.close();
  });

  it('refuses each as a field key, and makes no field', async () => {
    for (const key of RESERVED_FIELD_KEYS) {
      const response = await fields
        .create({
          entityType: 'campus',
          key,
          label: 'Reserved',
          dataType: 'text',
          required: false,
          sensitive: false,
        })
        .expect(400);
      expect(errorSummary(response), key).toEqual({ error: 'validation_failed', fields: ['key'] });
    }
    const listed = definitionListSchema.parse(bodyOf(await fields.list().expect(200))).definitions;
    expect(listed.map((definition) => definition.key)).toEqual(['motto']);
  });

  it('refuses each on create as unknown_field, alone or all together, and makes no campus', async () => {
    for (const key of RESERVED_FIELD_KEYS) {
      const response = await campuses.create(campusBody('Reserved', valuesFor([key]))).expect(400);
      expect(errorOf(response).fields, key).toEqual(unknownFields([key]));
    }
    const all = await campuses
      .create(campusBody('Reserved', { ...valuesFor(RESERVED_FIELD_KEYS), motto: 'm' }))
      .expect(400);
    expect(errorOf(all).fields).toEqual(unknownFields(RESERVED_FIELD_KEYS));
    expect(campusesOf(await campuses.list().expect(200))).toEqual([]);
  });

  it('refuses each on update as unknown_field, and changes nothing', async () => {
    const made = campusOf(await campuses.create(campusBody('Kept', { motto: 'm' })).expect(201));
    for (const key of RESERVED_FIELD_KEYS) {
      const response = await campuses
        .update(made.id, { name: 'Changed', customValues: valuesFor([key]) })
        .expect(400);
      expect(errorOf(response).fields, key).toEqual(unknownFields([key]));
    }
    expect(campusOf(await campuses.get(made.id).expect(200))).toEqual(made);
    expect(await storedValues(fx, made.id)).toEqual({ motto: 'm' });
  });

  it('refuses each as the key of a filter', async () => {
    for (const key of RESERVED_FIELD_KEYS) {
      const response = await campuses.list(`?customKey=${key}&customValue=x`).expect(400);
      expect(Object.keys(errorOf(response).fields ?? {}), key).toEqual(['customKey']);
    }
  });
});
