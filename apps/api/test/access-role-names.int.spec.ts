// Role names are shown in lists and menus, where two names that look the same would make a manager pick the wrong role.
// So a name is stored in Unicode NFC, it is unique among the school's live roles whatever its case, and it must show:
// a name with no visible character, with a format character (a zero-width or direction-changing one), or with a lone
// surrogate is refused with 400. The other name rules: access-roles.int.spec.ts.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorSummary, roleApi, roleOf, signedInWith, type RoleApi } from './helpers/access';
import { CCI_HOST, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import { ctxFor } from './helpers/tenancy';

const NAME_REFUSED = { error: 'validation_failed', fields: ['name'] };
const NAME_TAKEN = { error: 'role_name_taken', fields: ['name'] };

describe('role names', () => {
  let fx: AuthFixture;
  let manager: RoleApi;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const signedIn = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: ['platform.role.manage'],
    });
    manager = roleApi(fx.api, CCI_HOST, signedIn.cookie);
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Creates a blank role with the name through the API, expecting 201, and returns it as the API shows it. */
  async function created(name: string): Promise<{ id: string; name: string }> {
    return roleOf(await manager.create({ name, requiresMfa: false, permissions: [] }).expect(201));
  }

  it.each([
    ['a braille blank alone', '\u2800'],
    ['Hangul fillers alone', '\u3164\uFFA0'],
    ['a variation selector alone', '\uFE0F'],
    ['a zero-width space inside', 'Front\u200Bdesk'],
    ['a word joiner inside', 'Front\u2060desk'],
    ['a right-to-left override inside', 'Front \u202Edesk'],
    ['a Mongolian vowel separator alone', '\u180E'],
    ['a soft hyphen inside', 'Front\u00ADdesk'],
    ['a lone high surrogate', 'Front desk \uD800'],
    ['a lone low surrogate', '\uDC00 Front desk'],
  ])('refuses a name with %s with 400, when created and when renamed', async (label, name) => {
    const refused = await manager.create({ name, requiresMfa: false, permissions: [] }).expect(400);
    expect(errorSummary(refused)).toEqual(NAME_REFUSED);
    const role = await created(`Renamed to ${label}`);
    expect(errorSummary(await manager.update(role.id, { name }).expect(400))).toEqual(NAME_REFUSED);
  });

  it('accepts names in any script, with accents, punctuation and symbols', async () => {
    const names = [
      'Registro acad\u00E9mico',
      '\u6559\u52A1\u5904',
      '\u0395\u03BB\u03BB\u03B7\u03BD\u03B9\u03BA\u03AC',
      'Evening office \u2014 2nd shift',
      'R&D',
    ];
    for (const name of names) {
      expect((await created(name)).name).toBe(name);
    }
  });

  it('stores a name in NFC, so composed and decomposed accents are one name', async () => {
    const composed = 'Caf\u00E9 staff';
    const role = await created('Cafe\u0301 staff');
    expect(role.name).toBe(composed);
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select name from platform.role where id = $1',
      [role.id],
    );
    expect(rows).toEqual([{ name: composed }]);
    const taken = await manager
      .create({ name: composed, requiresMfa: false, permissions: [] })
      .expect(409);
    expect(errorSummary(taken)).toEqual(NAME_TAKEN);
    const renamed = await created('Tea staff');
    const updated = await manager.update(renamed.id, { name: 'The\u0301 staff' }).expect(200);
    expect(roleOf(updated).name).toBe('Th\u00E9 staff');
  });

  it('keeps live names unique whatever their case, and frees a name once its role is archived', async () => {
    const twin = await created('Case Twin');
    const other = await created('Other Twin');
    for (const name of ['case twin', 'CASE TWIN']) {
      const taken = await manager.create({ name, requiresMfa: false, permissions: [] }).expect(409);
      expect(errorSummary(taken)).toEqual(NAME_TAKEN);
      expect(errorSummary(await manager.update(other.id, { name }).expect(409))).toEqual(
        NAME_TAKEN,
      );
    }
    // A role may change the case of its own name.
    const recased = await manager.update(twin.id, { name: 'case twin' }).expect(200);
    expect(roleOf(recased).name).toBe('case twin');
    await manager.archive(twin.id).expect(204);
    await created('CASE TWIN');
  });

  it('refuses a case twin in the database too, written directly by the app role', async () => {
    await created('Database Twin');
    const twin = sql`insert into platform.role (institution_id, name)
      values (${fx.cci.id}, 'DATABASE twin')`;
    await expect(fx.tenantDb.run(ctxFor(fx.cci), (trx) => twin.execute(trx))).rejects.toThrow(
      /violates unique constraint "role_name_unique"/,
    );
  });
});
