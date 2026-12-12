// Custom field definitions in the database and CustomFields.validate against them: the table's checks and grants, the
// index campus filters use, and what validate does with the live definitions of one school only.
import { sql } from 'kysely';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CustomFields } from '../src/platform/custom-fields/custom-fields.service';
import { RESERVED_FIELD_KEYS } from '../src/platform/custom-fields/field-types';
import { ValidationError } from '../src/platform/custom-fields/validation-error';
import type { RequestContext } from '../src/platform/db/types';
import { startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import { defineField, optionsOf } from './helpers/custom-fields';
import { ctxFor, seedInstitution } from './helpers/tenancy';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const INSUFFICIENT_PRIVILEGE = '42501';

describe('custom field definitions', () => {
  let fx: AuthFixture;
  let fields: CustomFields;
  let ctx: RequestContext;
  let n = 0;

  beforeAll(async () => {
    fx = await startAuthFixture();
    fields = fx.app.get(CustomFields);
    ctx = ctxFor(fx.cci);
  });

  afterAll(async () => {
    await fx.close();
  });

  function nextKey(): string {
    n += 1;
    return `field_${String(n)}`;
  }

  /** Inserts a row with the given columns over a valid text definition, as the app role. */
  async function insertRaw(columns: Record<string, unknown>): Promise<void> {
    await fx.tenantDb.run(ctx, async (trx) => {
      await sql`insert into platform.custom_field_definition
        (institution_id, entity_type, key, label, data_type, options, required, sensitive)
        values (${fx.cci.id}, ${columns['entity_type'] ?? 'campus'}, ${columns['key'] ?? nextKey()},
          ${columns['label'] ?? 'A label'}, ${columns['data_type'] ?? 'text'},
          ${columns['options'] ?? null}::jsonb, false, false)`.execute(trx);
    });
  }

  it('is a tenant table whose rows hold one of the known entity types, keys, data types and labels', async () => {
    await insertRaw({});
    const refused: Record<string, unknown>[] = [
      { entity_type: 'student' },
      { key: 'Upper' },
      { key: '1abc' },
      { key: 'has space' },
      { key: 'a'.repeat(64) },
      { key: '' },
      { data_type: 'money' },
      { label: '   ' },
      { label: 'x'.repeat(201) },
    ];
    for (const columns of refused) {
      await expect(insertRaw(columns), JSON.stringify(columns)).rejects.toMatchObject({
        code: CHECK_VIOLATION,
      });
    }
    await insertRaw({ key: 'a'.repeat(63) });
  });

  it('refuses a key named like a member of Object.prototype, which the key format alone would allow', async () => {
    for (const key of RESERVED_FIELD_KEYS) {
      await expect(insertRaw({ key }), key).rejects.toMatchObject({ code: CHECK_VIOLATION });
    }
    for (const key of ['constructor', 'prototype']) {
      await expect(insertRaw({ key }), key).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'custom_field_definition_key_not_reserved',
      });
    }
    await insertRaw({ key: 'constructor_name' });
  });

  it('has options exactly for the two choice types, as a non-empty list', async () => {
    const list = JSON.stringify(optionsOf('a'));
    await insertRaw({ data_type: 'choice', options: list });
    await insertRaw({ data_type: 'multi_choice', options: list });
    const refused: Record<string, unknown>[] = [
      { data_type: 'choice' },
      { data_type: 'choice', options: '[]' },
      { data_type: 'choice', options: '{}' },
      { data_type: 'text', options: list },
      { data_type: 'boolean', options: list },
    ];
    for (const columns of refused) {
      await expect(insertRaw(columns), JSON.stringify(columns)).rejects.toMatchObject({
        code: CHECK_VIOLATION,
      });
    }
  });

  it('never reuses a key of a school, archived or not, but another school may have the same key', async () => {
    await defineField(fx, fx.cci, { key: 'taken', dataType: 'text', archived: true });
    await expect(insertRaw({ key: 'taken' })).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
    await defineField(fx, fx.oak, { key: 'taken', dataType: 'number' });
  });

  it('lets the app role change only label, required, options and archived_at, never sensitive, and delete nothing', async () => {
    const id = await defineField(fx, fx.cci, {
      key: nextKey(),
      dataType: 'choice',
      options: optionsOf('a'),
    });
    const update = async (set: string): Promise<void> => {
      await fx.tenantDb.run(ctx, async (trx) => {
        await sql
          .raw(`update platform.custom_field_definition set ${set} where id = '${id}'`)
          .execute(trx);
      });
    };
    for (const allowed of [
      "label = 'New label'",
      'required = true',
      `options = '[{"value":"b","label":"B"}]'::jsonb`,
      'archived_at = now()',
    ]) {
      await update(allowed);
    }
    for (const denied of [
      // Fixed when the field is made: its values are stored encrypted, or plain, by it.
      'sensitive = true',
      'sensitive = false',
      "key = 'other'",
      "entity_type = 'campus'",
      "data_type = 'text', options = null",
      'institution_id = institution_id',
      'created_at = now()',
    ]) {
      await expect(update(denied), denied).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    }
    await expect(
      fx.tenantDb.run(ctx, async (trx) => {
        await sql
          .raw(`delete from platform.custom_field_definition where id = '${id}'`)
          .execute(trx);
      }),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });

  it('indexes the custom values of campuses with a GIN index, whose use it proves only as the owner, outside row security', async () => {
    const { rows } = await query(
      fx.testDb.adminUrl,
      `select indexdef from pg_indexes where tablename = 'campus' and indexname = 'campus_custom_values_idx'`,
    );
    expect(z.array(z.object({ indexdef: z.string() })).parse(rows)[0]?.indexdef).toContain(
      'USING gin (custom_values',
    );
    // As the superuser, which row security does not filter. Under row security (the app role) the planner never uses
    // this index: jsonb_contains is not leakproof, so the filter cannot run before the policy. A known gap for Phase 0.
    const client = new Client({ connectionString: fx.testDb.adminUrl });
    await client.connect();
    let plan: string;
    try {
      await client.query('set enable_seqscan = off');
      const result = await client.query<Record<string, string>>(
        `explain select id from platform.campus where custom_values @> '{"a": 1}'::jsonb`,
      );
      plan = result.rows.map((row) => Object.values(row).join('')).join('\n');
    } finally {
      await client.end();
    }
    expect(plan).toContain('campus_custom_values_idx');
  });

  /** The reasons validate refuses the values with, or null when it accepts them. */
  async function refusedWith(
    values: Record<string, unknown>,
    entityType = 'campus',
  ): Promise<Record<string, string> | null> {
    try {
      await fields.validate(ctx, entityType, values);
      return null;
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        return { ...error.fields };
      }
      throw error;
    }
  }

  it('validate returns the cleaned values for the live definitions of the school', async () => {
    const keys = {
      text: nextKey(),
      number: nextKey(),
      date: nextKey(),
      flag: nextKey(),
      pick: nextKey(),
      picks: nextKey(),
    };
    await defineField(fx, fx.cci, { key: keys.text, dataType: 'text', required: true });
    await defineField(fx, fx.cci, { key: keys.number, dataType: 'number' });
    await defineField(fx, fx.cci, { key: keys.date, dataType: 'date' });
    await defineField(fx, fx.cci, { key: keys.flag, dataType: 'boolean' });
    await defineField(fx, fx.cci, {
      key: keys.pick,
      dataType: 'choice',
      options: optionsOf('a', 'b'),
    });
    await defineField(fx, fx.cci, {
      key: keys.picks,
      dataType: 'multi_choice',
      options: optionsOf('a', 'b'),
    });
    // The campus definitions of the other school and archived ones of this school play no part.
    await defineField(fx, fx.oak, { key: nextKey(), dataType: 'text', required: true });
    const live = await fields.validate(ctx, 'campus', {
      [keys.text]: 'Café',
      [keys.number]: 4,
      [keys.date]: '2026-12-10',
      [keys.flag]: false,
      [keys.pick]: 'a',
      [keys.picks]: ['a', 'b'],
    });
    expect(live).toMatchObject({
      [keys.text]: 'Café',
      [keys.number]: 4,
      [keys.date]: '2026-12-10',
      [keys.flag]: false,
      [keys.pick]: 'a',
      [keys.picks]: ['a', 'b'],
    });
    expect(await refusedWith({ [keys.number]: 'x', [keys.pick]: 'c', nope: 1 })).toMatchObject({
      [keys.text]: 'required',
      [keys.number]: 'wrong_type',
      [keys.pick]: 'not_an_option',
      nope: 'unknown_field',
    });
  });

  it('validate gives unknown_field for an archived key and for an entity type with no definitions', async () => {
    const key = nextKey();
    await defineField(fx, fx.cci, { key, dataType: 'text', archived: true });
    expect(await refusedWith({ [key]: 'x' })).toMatchObject({ [key]: 'unknown_field' });
    expect(await refusedWith({ [key]: 'x' }, 'student')).toEqual({ [key]: 'unknown_field' });
  });

  it('validateIn reads inside the transaction it is given, so it sees a definition made there', async () => {
    const key = nextKey();
    // A school of its own, so the required fields made above do not apply.
    const school = await seedInstitution(fx.systemDb);
    const schoolCtx = ctxFor(school);
    const cleaned = await fx.tenantDb.run(schoolCtx, async (trx) => {
      await trx
        .insertInto('platform.custom_field_definition')
        .values({
          institution_id: school.id,
          entity_type: 'campus',
          key,
          label: 'Made inside',
          data_type: 'number',
        })
        .execute();
      return fields.validateIn(trx, { ctx: schoolCtx, entityType: 'campus', values: { [key]: 1 } });
    });
    expect(cleaned).toMatchObject({ [key]: 1 });
  });
});
