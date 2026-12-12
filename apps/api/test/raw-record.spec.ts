// A request's custom values arrive with every key the JSON had. Nest's validation pipe strips __proto__, constructor and
// prototype from every object of a body, and class-transformer skips keys that name members of Object.prototype, so a
// free-form record is read from the parsed JSON's own keys, into an object with no prototype, before either runs.
// Each such key is then refused as unknown_field: custom-values-keys.int.spec.ts.
import type { ArgumentMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { RESERVED_FIELD_KEYS } from '../src/platform/custom-fields/field-types';
import { createValidationPipe } from '../src/platform/http/validation.pipe';
import { CreateCampusRequest, UpdateCampusRequest } from '../src/platform/tenancy/campus.request';

/** Every reserved key with a value, as JSON text, so __proto__ is an own key as the body parser makes it. */
const RAW_VALUES = `{${RESERVED_FIELD_KEYS.map((key, index) => `"${key}":${String(index)}`).join(',')},"ok":"x"}`;

async function piped(metatype: ArgumentMetadata['metatype'], json: string): Promise<unknown> {
  const body: unknown = JSON.parse(json);
  const request: unknown = await createValidationPipe().transform(body, {
    type: 'body',
    metatype,
    data: undefined,
  });
  return request;
}

function customValuesOf(request: unknown): Readonly<Record<string, unknown>> {
  if (
    !(request instanceof CreateCampusRequest || request instanceof UpdateCampusRequest) ||
    request.customValues === undefined
  ) {
    throw new Error('Expected a campus request with custom values');
  }
  return request.customValues;
}

describe('a free-form record in a request', () => {
  it('keeps every own key of the JSON, in an object with no prototype', async () => {
    for (const [metatype, rest] of [
      [CreateCampusRequest, '"name":"Main","timeZone":"UTC",'],
      [UpdateCampusRequest, ''],
    ] as const) {
      const values = customValuesOf(await piped(metatype, `{${rest}"customValues":${RAW_VALUES}}`));
      expect(Object.getPrototypeOf(values)).toBeNull();
      expect(Object.keys(values).sort()).toEqual([...RESERVED_FIELD_KEYS, 'ok'].sort());
      expect(Object.entries(values).find(([key]) => key === '__proto__')?.[1]).toBe(
        RESERVED_FIELD_KEYS.indexOf('__proto__'),
      );
      expect(values['ok']).toBe('x');
    }
  });

  it('still refuses custom values that are not an object', async () => {
    for (const customValues of ['"x"', '[]', '1']) {
      await expect(
        piped(
          CreateCampusRequest,
          `{"name":"Main","timeZone":"UTC","customValues":${customValues}}`,
        ),
        customValues,
      ).rejects.toMatchObject({ body: { error: 'validation_failed' } });
    }
  });

  it('strips the prototype keys from the rest of the body as before', async () => {
    const response = piped(
      CreateCampusRequest,
      '{"name":"Main","timeZone":"UTC","constructor":{"prototype":{"polluted":true}}}',
    );
    await expect(response).resolves.toBeInstanceOf(CreateCampusRequest);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
});
