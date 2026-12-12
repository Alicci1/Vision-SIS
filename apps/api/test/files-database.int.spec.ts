// What the database itself guarantees about platform.file_object (migration 0017), whatever the app does. The owner
// link is an exclusive arc: owner_type names the kind, exactly that kind's column is set, owner_id equals it, and the
// campus column is a composite foreign key to a campus of the same school. A row starts pending (the app cannot name a
// status, size or hash); only a pending row changes its status, size or hash, and a stored one has both, the hash as 64
// lowercase hex digits. Names, content types and the owner never change, and the uploader is an account.
import type { Insertable } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlatformFileObject } from '../src/platform/db/generated/db';
import { startAuthFixture, type AuthFixture } from './helpers/auth';
import { UNKNOWN_ID } from './helpers/access';
import { asTableOwnerAt } from './helpers/operator';
import { createCampus, ctxFor } from './helpers/tenancy';

const HASH = 'a'.repeat(64);
const CHECK = /violates check constraint/;
const DENIED = /permission denied/;
const SETTLED = /a stored or failed file keeps its status, size and hash/;

describe('the file table', () => {
  let fx: AuthFixture;
  let campus: string;
  let oakCampus: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    campus = await createCampus(fx.tenantDb, ctxFor(fx.cci), 'Invented campus');
    oakCampus = await createCampus(fx.tenantDb, ctxFor(fx.oak), 'Oak campus');
  });

  afterAll(async () => {
    await fx.close();
  });

  /** An ordinary file of CCI's own, with the changes given. */
  function fileOf(
    changes: Partial<Insertable<PlatformFileObject>> = {},
  ): Insertable<PlatformFileObject> {
    return {
      institution_id: fx.cci.id,
      owner_type: 'institution',
      owner_id: fx.cci.id,
      campus_id: null,
      name: 'Invented notes.txt',
      content_type: 'text/plain',
      ...changes,
    };
  }

  /** Inserts the file as the app role at CCI and returns its id. */
  async function insert(file: Insertable<PlatformFileObject>): Promise<string> {
    const row = await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx.insertInto('platform.file_object').values(file).returning('id').executeTakeFirstOrThrow(),
    );
    return row.id;
  }

  /** Changes the file as the app role at CCI. */
  async function update(id: string, set: Partial<Insertable<PlatformFileObject>>): Promise<void> {
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx.updateTable('platform.file_object').set(set).where('id', '=', id).execute(),
    );
  }

  it('takes a file of the school itself or of one of its campuses, starting pending', async () => {
    const own = await insert(fileOf());
    const campusFile = await insert(
      fileOf({ owner_type: 'campus', owner_id: campus, campus_id: campus }),
    );
    const rows = await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx
        .selectFrom('platform.file_object')
        .select(['status', 'size_bytes', 'sha256'])
        .where('id', 'in', [own, campusFile])
        .execute(),
    );
    expect(rows).toEqual([
      { status: 'pending', size_bytes: null, sha256: null },
      { status: 'pending', size_bytes: null, sha256: null },
    ]);
  });

  it.each<[string, () => Partial<Insertable<PlatformFileObject>>]>([
    ['an owner type it does not know', () => ({ owner_type: 'person' })],
    ['a school owner that is another school', () => ({ owner_id: fx.oak.id })],
    ['a school owner with a campus set', () => ({ campus_id: campus })],
    ['a campus owner without its campus', () => ({ owner_type: 'campus', owner_id: campus })],
    [
      'a campus owner that is not its campus',
      () => ({ owner_type: 'campus', owner_id: fx.cci.id, campus_id: campus }),
    ],
    ['an empty name', () => ({ name: '' })],
    ['a name of 256 characters', () => ({ name: 'a'.repeat(256) })],
    ['a content type with parameters', () => ({ content_type: 'text/plain; charset=utf-8' })],
    ['a content type in capitals', () => ({ content_type: 'Text/Plain' })],
    ['a content type of 256 characters', () => ({ content_type: `a/${'b'.repeat(254)}` })],
  ])('refuses %s', async (_case, changes) => {
    await expect(insert(fileOf(changes()))).rejects.toThrow(CHECK);
  });

  it('refuses another school’s campus as a campus owner, and an uploader that is no account', async () => {
    await expect(
      insert(fileOf({ owner_type: 'campus', owner_id: oakCampus, campus_id: oakCampus })),
    ).rejects.toThrow(/violates foreign key constraint "file_object_of_campus"/);
    await expect(insert(fileOf({ uploaded_by: UNKNOWN_ID }))).rejects.toThrow(
      /violates foreign key constraint/,
    );
  });

  it.each<[string, Partial<Insertable<PlatformFileObject>>]>([
    ['a status', { status: 'stored' }],
    ['a size', { size_bytes: '1' }],
    ['a hash', { sha256: HASH }],
  ])('does not let the app name %s for a new row', async (_case, changes) => {
    await expect(insert(fileOf(changes))).rejects.toThrow(DENIED);
  });

  it.each<[string, () => Partial<Insertable<PlatformFileObject>>]>([
    ['a name', () => ({ name: 'Renamed.txt' })],
    ['a content type', () => ({ content_type: 'text/csv' })],
    ['an owner', () => ({ owner_type: 'campus', owner_id: campus, campus_id: campus })],
    ['an uploader', () => ({ uploaded_by: null })],
  ])('does not let the app change %s', async (_case, set) => {
    const id = await insert(fileOf());
    await expect(update(id, set())).rejects.toThrow(DENIED);
  });

  it.each<[string, Partial<Insertable<PlatformFileObject>>]>([
    ['without a size', { status: 'stored', sha256: HASH }],
    ['without a hash', { status: 'stored', size_bytes: '1' }],
    ['with a hash in capitals', { status: 'stored', size_bytes: '1', sha256: 'A'.repeat(64) }],
    ['with a hash of 63 digits', { status: 'stored', size_bytes: '1', sha256: 'a'.repeat(63) }],
    ['with a negative size', { status: 'stored', size_bytes: '-1', sha256: HASH }],
    ['with a size past 25 MiB', { status: 'stored', size_bytes: '26214401', sha256: HASH }],
    ['with a status it does not know', { status: 'deleted' }],
  ])('refuses a file stored %s', async (_case, set) => {
    const id = await insert(fileOf());
    await expect(update(id, set)).rejects.toThrow(CHECK);
  });

  it('lets only a pending file change its status, size or hash, for the owner too', async () => {
    const stored = await insert(fileOf());
    await update(stored, { status: 'stored', size_bytes: '1', sha256: HASH });
    const failed = await insert(fileOf());
    await update(failed, { status: 'failed' });
    for (const set of [
      { status: 'failed' },
      { status: 'pending' },
      { size_bytes: '2' },
      { sha256: 'b'.repeat(64) },
    ]) {
      await expect(update(stored, set)).rejects.toThrow(SETTLED);
    }
    await expect(
      update(failed, { status: 'stored', size_bytes: '1', sha256: HASH }),
    ).rejects.toThrow(SETTLED);
    await expect(
      asTableOwnerAt(fx, fx.cci, (trx) =>
        trx
          .updateTable('platform.file_object')
          .set({ status: 'failed' })
          .where('id', '=', stored)
          .execute(),
      ),
    ).rejects.toThrow(SETTLED);
    // Archiving is still allowed.
    await update(stored, { archived_at: fx.clock.now() });
    await update(failed, { archived_at: fx.clock.now() });
  });
});
