import { expect, it } from 'vitest';
import { errorOf } from './access';
import { CCI_HOST } from './auth';
import type { FileFixture } from './file-stores';
import {
  allFileRows,
  downloadUrlOf,
  FILE_NOT_FOUND,
  FILES_PATH,
  fileRowOf,
  institutionFile,
  inventedBytes,
  MAX_FILE_BYTES,
  PAYLOAD_TOO_LARGE,
  sha256Hex,
  uploadedIdOf,
  uploadHeaders,
} from './files';
import { jsonBodyOf, postChunked } from './http-stream';

const MIB = 1024 * 1024;
/** How long a URL from the route works. */
export const URL_LIFETIME_MS = 300_000;
// Above one S3 multipart part (5 MiB), so a round trip in S3 goes through more than one part.
const ROUND_TRIP_BYTES = 6 * MIB + 123;

/** The start of the whole second the moment, in milliseconds since the epoch, falls in. */
export function wholeSecond(milliseconds: number): number {
  return Math.floor(milliseconds / 1000) * 1000;
}

/**
 * The behaviour every file store must show, for the test file to run against its store (Task 13, R8): a round trip
 * gives back the same bytes; a name is metadata only and never part of the storage key; another school's file is not
 * found; a body over 25 MiB is refused with 413, whether it declares its length or arrives chunked, and leaves nothing
 * stored. The URL's lifetime is checked by each store's own test file, as each store keeps time its own way.
 */
export function fileStoreBehaviour(fixture: () => FileFixture): void {
  it('stores the bytes and gives the same bytes back by URL', async () => {
    const ff = fixture();
    const bytes = inventedBytes(ROUND_TRIP_BYTES);
    const meta = institutionFile(ff.fx.cci, {
      name: 'Invented report.pdf',
      contentType: 'application/pdf',
    });
    const id = uploadedIdOf(await ff.cci.upload(bytes, meta).expect(201));
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      institution_id: ff.fx.cci.id,
      owner_type: 'institution',
      owner_id: ff.fx.cci.id,
      campus_id: null,
      name: 'Invented report.pdf',
      content_type: 'application/pdf',
      size_bytes: String(ROUND_TRIP_BYTES),
      sha256: sha256Hex(bytes),
      status: 'stored',
      uploaded_by: ff.cciMember.id,
      archived_at: null,
    });
    const before = ff.fx.clock.now().getTime();
    const { url, expiresAt } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const after = ff.fx.clock.now().getTime();
    // 300 seconds from the whole second the URL was issued in, by the app's clock.
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(wholeSecond(before) + URL_LIFETIME_MS);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(wholeSecond(after) + URL_LIFETIME_MS);
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers['content-type']).toBe('application/pdf');
    expect(downloaded.headers['content-disposition']).toBe(
      "attachment; filename*=UTF-8''Invented%20report.pdf",
    );
    expect(downloaded.body.equals(bytes)).toBe(true);
  });

  it.each([
    ['../../etc/passwd', "attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd"],
    [
      '学生の成績 (Ünïcödé) *1*.txt',
      "attachment; filename*=UTF-8''%E5%AD%A6%E7%94%9F%E3%81%AE%E6%88%90%E7%B8%BE%20%28%C3%9Cn%C3%AFc%C3%B6d%C3%A9%29%20%2A1%2A.txt",
    ],
    ['C:\\Windows\\win.ini', "attachment; filename*=UTF-8''C%3A%5CWindows%5Cwin.ini"],
  ])('keeps the name %j as metadata only, never in the storage key', async (name, disposition) => {
    const ff = fixture();
    const before = await ff.storedKeys();
    const id = uploadedIdOf(
      await ff.cci.upload(inventedBytes(100), institutionFile(ff.fx.cci, { name })).expect(201),
    );
    expect((await fileRowOf(ff.fx, id)).name).toBe(name);
    // The store gained exactly one object, under the school's id and the file's id, and nothing else.
    expect((await ff.storedKeys()).filter((key) => !before.includes(key))).toEqual([
      `${ff.fx.cci.id}/${id}`,
    ]);
    const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers['content-disposition']).toBe(disposition);
  });

  it('answers 404 for another school’s file, and for an id no file has', async () => {
    const ff = fixture();
    const id = uploadedIdOf(
      await ff.cci.upload(inventedBytes(10), institutionFile(ff.fx.cci)).expect(201),
    );
    expect(errorOf(await ff.oak.url(id).expect(404))).toEqual(FILE_NOT_FOUND);
    expect(errorOf(await ff.cci.url('6d2c3b1a-0f4e-4a8b-9c7d-5e6f7a8b9c0d').expect(404))).toEqual(
      FILE_NOT_FOUND,
    );
    await ff.cci.url('not-a-uuid').expect(400);
  });

  // A UUID's case does not matter, and the API takes either; the object is stored under the database's own spelling.
  it('gives a working URL for an id written in capitals, built from the stored id', async () => {
    const ff = fixture();
    const bytes = inventedBytes(40);
    const id = uploadedIdOf(await ff.cci.upload(bytes, institutionFile(ff.fx.cci)).expect(201));
    expect(id).toBe(id.toLowerCase());
    const { url } = downloadUrlOf(await ff.cci.url(id.toUpperCase()).expect(200));
    expect(url).toContain(id);
    expect(url).not.toContain(id.toUpperCase());
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.equals(bytes)).toBe(true);
  });

  it('accepts a file of exactly 25 MiB', async () => {
    const ff = fixture();
    const bytes = inventedBytes(MAX_FILE_BYTES);
    const id = uploadedIdOf(await ff.cci.upload(bytes, institutionFile(ff.fx.cci)).expect(201));
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      status: 'stored',
      size_bytes: String(MAX_FILE_BYTES),
      sha256: sha256Hex(bytes),
    });
  });

  it('refuses 26 MiB with a declared length with 413, and writes no row and no object', async () => {
    const ff = fixture();
    const rows = await allFileRows(ff.fx);
    const keys = await ff.storedKeys();
    const response = await ff.cci
      .upload(inventedBytes(26 * MIB), institutionFile(ff.fx.cci))
      .expect(413);
    expect(errorOf(response)).toEqual(PAYLOAD_TOO_LARGE);
    expect(await allFileRows(ff.fx)).toEqual(rows);
    expect(await ff.storedKeys()).toEqual(keys);
  });

  it('refuses a chunked body past 25 MiB with 413, its row failed and nothing left in the store', async () => {
    const ff = fixture();
    const keys = await ff.storedKeys();
    const before = (await allFileRows(ff.fx)).map((row) => row.id);
    const response = await postChunked(
      ff.fx.app.server,
      FILES_PATH,
      {
        Host: CCI_HOST,
        Cookie: ff.cciCookie,
        ...uploadHeaders(institutionFile(ff.fx.cci)),
      },
      26 * MIB,
    );
    expect(response.status).toBe(413);
    expect(jsonBodyOf(response)).toEqual(PAYLOAD_TOO_LARGE);
    const added = (await allFileRows(ff.fx)).filter((row) => !before.includes(row.id));
    expect(added.map((row) => [row.status, row.size_bytes, row.sha256])).toEqual([
      ['failed', null, null],
    ]);
    expect(await ff.storedKeys()).toEqual(keys);
  });
}
