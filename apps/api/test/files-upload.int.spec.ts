// What POST /files takes, in the local store. The body is the file's bytes as application/octet-stream, the one route
// whose body is not JSON (Task 13, R3): every other type is 415 there, and octet-stream is still 415 everywhere else.
// The metadata travels in headers, the name percent-encoded UTF-8: a missing or malformed header is 400, naming it. A
// name is NFC, 1 to 255 characters, with no control or format characters; a content type is a lowercase type/subtype.
// The owner is the school itself or one of its live campuses: any other is 404, and nothing is written.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileInputError } from '../src/platform/files/file-errors';
import { FileStore } from '../src/platform/files/file-store';
import { errorOf, memberCtx } from './helpers/access';
import { CCI_HOST } from './helpers/auth';
import { startFileFixture, type FileFixture } from './helpers/file-stores';
import {
  allFileRows,
  fileRowOf,
  FILES_PATH,
  institutionFile,
  inventedBytes,
  OCTET_STREAM,
  OWNER_NOT_FOUND,
  sha256Hex,
  UNSUPPORTED_MEDIA_TYPE,
  uploadedIdOf,
  uploadHeaders,
  type FileMeta,
} from './helpers/files';
import { jsonOf, sendRaw } from './helpers/raw-http';
import { createCampus, ctxFor } from './helpers/tenancy';

const UNKNOWN_ID = '6d2c3b1a-0f4e-4a8b-9c7d-5e6f7a8b9c0d';
const NAME = 'X-File-Name';
const CONTENT_TYPE = 'X-File-Content-Type';
const OWNER_TYPE = 'X-File-Owner-Type';
const OWNER_ID = 'X-File-Owner-Id';

describe('uploading a file', () => {
  let ff: FileFixture;

  beforeAll(async () => {
    ff = await startFileFixture('local');
  });

  afterAll(async () => {
    await ff.close();
  });

  /** The upload headers of an ordinary file of CCI's, with the changes given; undefined leaves a header out. */
  function headersWith(
    changes: Readonly<Record<string, string | undefined>>,
  ): Record<string, string> {
    const headers: Record<string, string | undefined> = {
      ...uploadHeaders(institutionFile(ff.fx.cci)),
      ...changes,
    };
    return Object.fromEntries(
      Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
  }

  it.each<[string, string | undefined, string]>([
    [NAME, undefined, 'name'],
    [NAME, '', 'name'],
    [NAME, '%E0%A4', 'name'],
    [NAME, '%ZZnotes.txt', 'name'],
    [NAME, 'raw space.txt', 'name'],
    [NAME, '%07bell.txt', 'name'],
    [NAME, '%E2%80%8Bhidden.txt', 'name'],
    [NAME, '%ED%A0%80.txt', 'name'],
    [NAME, 'a'.repeat(256), 'name'],
    [CONTENT_TYPE, undefined, 'contentType'],
    [CONTENT_TYPE, 'text/plain; charset=utf-8', 'contentType'],
    [CONTENT_TYPE, 'text', 'contentType'],
    [CONTENT_TYPE, 'text/', 'contentType'],
    [CONTENT_TYPE, 'text/pla in', 'contentType'],
    [CONTENT_TYPE, `a/${'b'.repeat(254)}`, 'contentType'],
    [OWNER_TYPE, undefined, 'ownerType'],
    [OWNER_TYPE, 'person', 'ownerType'],
    [OWNER_TYPE, 'Institution', 'ownerType'],
    [OWNER_ID, undefined, 'ownerId'],
    [OWNER_ID, 'not-a-uuid', 'ownerId'],
  ])('refuses %s %j with 400 naming %s, and writes nothing', async (header, value, field) => {
    const rows = await allFileRows(ff.fx);
    const response = await ff.cci
      .uploadWith(inventedBytes(8), headersWith({ [header]: value }))
      .expect(400);
    const error = errorOf(response);
    expect(error).toMatchObject({
      error: 'validation_failed',
      message: 'The request is not valid.',
    });
    expect(Object.keys(error.fields ?? {})).toEqual([field]);
    expect(await allFileRows(ff.fx)).toEqual(rows);
  });

  it.each<[FileInputError['field'], Partial<FileMeta>]>([
    ['name', { name: 'bell\u0007.txt' }],
    ['contentType', { contentType: 'text/plain; charset=utf-8' }],
    ['ownerType', { ownerType: 'person' }],
    ['ownerId', { ownerId: 'not-a-uuid' }],
  ])(
    'has FileStore itself refuse a %s that is not valid, for callers besides the route',
    async (field, changes) => {
      const rows = await allFileRows(ff.fx);
      const put = ff.fx.app.get(FileStore).put(memberCtx(ff.cciMember, ff.fx.cci), {
        ...institutionFile(ff.fx.cci, changes),
        body: inventedBytes(8),
      });
      await expect(put).rejects.toBeInstanceOf(FileInputError);
      await expect(put).rejects.toMatchObject({ field });
      expect(await allFileRows(ff.fx)).toEqual(rows);
    },
  );

  it.each([
    ['a name of 255 characters', `${'a'.repeat(251)}.txt`, `${'a'.repeat(251)}.txt`],
    ['a name of 255 characters outside the BMP', '📄'.repeat(255), '📄'.repeat(255)],
    ['a decomposed name, stored in NFC', 'Cafe\u0301.txt', 'Caf\u00e9.txt'],
  ])('takes %s', async (_case, name, stored) => {
    const id = uploadedIdOf(
      await ff.cci.upload(inventedBytes(8), institutionFile(ff.fx.cci, { name })).expect(201),
    );
    expect((await fileRowOf(ff.fx, id)).name).toBe(stored);
  });

  it('stores the content type in lowercase, and takes the owner id in any case', async () => {
    const meta = institutionFile(ff.fx.cci, {
      contentType: 'Application/VND.Invented+JSON',
      ownerId: ff.fx.cci.id.toUpperCase(),
    });
    const id = uploadedIdOf(await ff.cci.upload(inventedBytes(8), meta).expect(201));
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      content_type: 'application/vnd.invented+json',
      owner_id: ff.fx.cci.id,
    });
  });

  it('stores an empty file', async () => {
    const id = uploadedIdOf(
      await ff.cci.upload(Buffer.alloc(0), institutionFile(ff.fx.cci)).expect(201),
    );
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      status: 'stored',
      size_bytes: '0',
      sha256: sha256Hex(Buffer.alloc(0)),
    });
  });

  it('files a campus’s file under the campus', async () => {
    const campus = await createCampus(ff.fx.tenantDb, ctxFor(ff.fx.cci), 'Invented campus');
    const meta: FileMeta = institutionFile(ff.fx.cci, { ownerType: 'campus', ownerId: campus });
    const id = uploadedIdOf(await ff.cci.upload(inventedBytes(8), meta).expect(201));
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      owner_type: 'campus',
      owner_id: campus,
      campus_id: campus,
    });
  });

  it('answers 404 alike for an owner that is archived, unknown or another school’s, and writes nothing', async () => {
    const archived = await createCampus(ff.fx.tenantDb, ctxFor(ff.fx.cci), 'Archived campus');
    await ff.fx.tenantDb.run(ctxFor(ff.fx.cci), (trx) =>
      trx
        .updateTable('platform.campus')
        .set({ archived_at: ff.fx.clock.now() })
        .where('id', '=', archived)
        .execute(),
    );
    const oakCampus = await createCampus(ff.fx.tenantDb, ctxFor(ff.fx.oak), 'Oak campus');
    const owners: [string, string][] = [
      ['campus', archived],
      ['campus', oakCampus],
      ['campus', UNKNOWN_ID],
      // A campus's id is not the school's.
      ['institution', archived],
      ['institution', ff.fx.oak.id],
      ['institution', UNKNOWN_ID],
    ];
    const rows = await allFileRows(ff.fx);
    for (const [ownerType, ownerId] of owners) {
      const meta = institutionFile(ff.fx.cci, { ownerType, ownerId });
      expect(errorOf(await ff.cci.upload(inventedBytes(8), meta).expect(404))).toEqual(
        OWNER_NOT_FOUND,
      );
    }
    expect(await allFileRows(ff.fx)).toEqual(rows);
  });

  it.each([
    [
      'multipart/form-data; boundary=x',
      '--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nInvented\r\n--x--',
    ],
    ['text/plain', 'Invented text'],
    ['application/json', '{"name":"Invented"}'],
    ['application/x-www-form-urlencoded', 'name=Invented'],
  ])('refuses a %s body with 415 and writes nothing', async (contentType, body) => {
    const rows = await allFileRows(ff.fx);
    const response = await ff.cci
      .uploadWith(body, headersWith({ 'Content-Type': contentType }))
      .expect(415);
    expect(errorOf(response)).toEqual(UNSUPPORTED_MEDIA_TYPE);
    expect(await allFileRows(ff.fx)).toEqual(rows);
  });

  it('refuses an upload that names no content type, even with no body', async () => {
    // Raw, as supertest would name a type of its own.
    const response = await sendRaw(ff.fx.app.server, [
      `POST ${FILES_PATH} HTTP/1.1`,
      `Host: ${CCI_HOST}`,
      `Cookie: ${ff.cciCookie}`,
      'Content-Length: 0',
      ...Object.entries(headersWith({ 'Content-Type': undefined })).map(
        ([name, value]) => `${name}: ${value}`,
      ),
    ]);
    expect(response.status).toBe(415);
    expect(jsonOf(response)).toEqual(UNSUPPORTED_MEDIA_TYPE);
  });

  it('refuses a JSON body sent to the upload route by another spelling of its path', async () => {
    const response = await ff.fx.api
      .post(`${FILES_PATH}/`)
      .set('Host', CCI_HOST)
      .set('Cookie', ff.cciCookie)
      .set(headersWith({ 'Content-Type': 'application/json' }))
      .send('{}')
      .expect(415);
    expect(errorOf(response)).toEqual(UNSUPPORTED_MEDIA_TYPE);
  });

  it('refuses a metadata header sent twice, naming it', async () => {
    // Raw, as supertest joins a repeated header into one.
    const response = await sendRaw(ff.fx.app.server, [
      `POST ${FILES_PATH} HTTP/1.1`,
      `Host: ${CCI_HOST}`,
      `Cookie: ${ff.cciCookie}`,
      'Content-Length: 0',
      ...Object.entries(headersWith({})).map(([name, value]) => `${name}: ${value}`),
      'X-File-Name: second.txt',
    ]);
    expect(response.status).toBe(400);
    expect(Object.keys(errorOf({ body: jsonOf(response) }).fields ?? {})).toEqual(['name']);
  });

  // Why the exception is safe: a page on another origin must ask first, and is never allowed.
  it('grants no CORS preflight for an upload, from a sibling school’s address or anywhere else', async () => {
    const response = await ff.fx.api
      .options(FILES_PATH)
      .set('Host', CCI_HOST)
      .set('Origin', 'https://oak.test.local')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type, x-file-name');
    expect(
      Object.keys(response.headers).filter((name) => name.startsWith('access-control-')),
    ).toEqual([]);
  });

  it.each([
    ['POST', '/api/v1/auth/sign-in'],
    ['POST', '/api/v1/campuses'],
    ['POST', '/api/v1/files/6d2c3b1a-0f4e-4a8b-9c7d-5e6f7a8b9c0d/url'],
    ['PUT', FILES_PATH],
  ])('still refuses an application/octet-stream body on %s %s with 415', async (method, path) => {
    const base = method === 'PUT' ? ff.fx.api.put(path) : ff.fx.api.post(path);
    const response = await base
      .set('Host', CCI_HOST)
      .set('Cookie', ff.cciCookie)
      .set('Content-Type', OCTET_STREAM)
      .send(inventedBytes(16))
      .expect(415);
    expect(errorOf(response)).toEqual(UNSUPPORTED_MEDIA_TYPE);
  });
});
