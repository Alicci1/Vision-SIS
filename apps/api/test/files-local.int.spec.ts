// Files in the local store (FILE_STORE=local): the behaviour every store shares (helpers/file-behaviour.ts), and the
// local store's own download route. Its URL is root-relative and served at the school's own address; it is the
// capability, so it needs no session, and its signature binds the school, the file and the expiry. Every refused
// download is the same 404, and the app's clock decides the expiry. Names, content types, URLs and signatures are never
// logged.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileStore } from '../src/platform/files/file-store';
import { parseFileId } from '../src/platform/ids';
import { errorOf, memberCtx } from './helpers/access';
import { CCI_HOST, OAK_HOST } from './helpers/auth';
import { fileStoreBehaviour, URL_LIFETIME_MS } from './helpers/file-behaviour';
import { startFileFixture, type FileFixture } from './helpers/file-stores';
import {
  downloadUrlOf,
  FILE_NOT_FOUND,
  FILES_PATH,
  institutionFile,
  inventedBytes,
  uploadedIdOf,
  uploadHeaders,
} from './helpers/files';
import { jsonBodyOf, postChunked, type StreamedResponse } from './helpers/http-stream';
import { ctxFor } from './helpers/tenancy';

const CONTENT_URL =
  /^\/api\/v1\/files\/([0-9a-f-]{36})\/content\?expires=(\d+)&signature=([A-Za-z0-9_-]{43})$/;

interface ContentUrl {
  readonly id: string;
  readonly expires: string;
  readonly signature: string;
}

function partsOf(url: string): ContentUrl {
  const [, id = '', expires = '', signature = ''] = CONTENT_URL.exec(url) ?? [];
  return { id, expires, signature };
}

function contentUrl(parts: ContentUrl): string {
  return `${FILES_PATH}/${parts.id}/content?expires=${parts.expires}&signature=${parts.signature}`;
}

/** A refusal as a client sees it: the status, the body and every header but Date. */
function refusalOf(response: StreamedResponse): unknown {
  const headers = Object.entries(response.headers).filter(([name]) => name !== 'date');
  return { status: response.status, body: jsonBodyOf(response), headers };
}

describe('the local file store', () => {
  let ff: FileFixture;

  beforeAll(async () => {
    ff = await startFileFixture('local');
  });

  afterAll(async () => {
    await ff.close();
  });

  fileStoreBehaviour(() => ff);

  async function upload(name = 'Invented notes.txt'): Promise<string> {
    return uploadedIdOf(
      await ff.cci.upload(inventedBytes(64), institutionFile(ff.fx.cci, { name })).expect(201),
    );
  }

  it('serves a download at a root-relative URL of the school’s address, with headers that keep it inert', async () => {
    const bytes = Buffer.from('<script>alert("invented")</script>');
    const meta = institutionFile(ff.fx.cci, {
      name: 'Invented page.html',
      contentType: 'text/html',
    });
    const id = uploadedIdOf(await ff.cci.upload(bytes, meta).expect(201));
    const { url, expiresAt } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const parts = partsOf(url);
    expect(parts.id).toBe(id);
    expect(Number(parts.expires) * 1000).toBe(Date.parse(expiresAt));
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.equals(bytes)).toBe(true);
    expect(downloaded.headers).toMatchObject({
      'content-type': 'text/html',
      'content-disposition': "attachment; filename*=UTF-8''Invented%20page.html",
      'content-length': String(bytes.length),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store',
    });
  });

  it('works until its lifetime ends by the app’s clock, then answers 404', async () => {
    const id = await upload();
    const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
    ff.fx.clock.advance(URL_LIFETIME_MS - 1);
    expect((await ff.download(url)).status).toBe(200);
    ff.fx.clock.advance(1);
    expect(refusalOf(await ff.download(url))).toMatchObject({ status: 404, body: FILE_NOT_FOUND });
  });

  it('takes the lifetime FileStore is given, in seconds', async () => {
    const id = await upload();
    const files = ff.fx.app.get(FileStore);
    const url = await files.getDownloadUrl(memberCtx(ff.cciMember, ff.fx.cci), parseFileId(id), 1);
    expect((await ff.download(url)).status).toBe(200);
    ff.fx.clock.advance(1000);
    expect((await ff.download(url)).status).toBe(404);
  });

  it('answers every refused download alike, with or without a session', async () => {
    const id = await upload();
    const other = await upload();
    const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const { url: otherUrl } = downloadUrlOf(await ff.cci.url(other).expect(200));
    const parts = partsOf(url);
    const flipped = `${parts.signature.slice(0, -1)}${parts.signature.endsWith('A') ? 'B' : 'A'}`;
    const refusals: StreamedResponse[] = [
      await ff.download(contentUrl({ ...parts, signature: flipped })),
      await ff.download(contentUrl({ ...parts, signature: partsOf(otherUrl).signature })),
      await ff.download(contentUrl({ ...parts, expires: String(Number(parts.expires) + 1) })),
      await ff.download(`${FILES_PATH}/${id}/content?expires=${parts.expires}`),
      await ff.download(`${FILES_PATH}/${id}/content?signature=${parts.signature}`),
      await ff.download(`${FILES_PATH}/${id}/content`),
      // The same URL at another school's address: the signature binds the school.
      await ff.download(url, OAK_HOST),
    ];
    // A file archived after its URL was issued.
    await ff.fx.tenantDb.run(ctxFor(ff.fx.cci), (trx) =>
      trx
        .updateTable('platform.file_object')
        .set({ archived_at: ff.fx.clock.now() })
        .where('id', '=', other)
        .execute(),
    );
    refusals.push(await ff.download(otherUrl));
    // An archived file gets no new URL either.
    expect(errorOf(await ff.cci.url(other).expect(404))).toEqual(FILE_NOT_FOUND);
    // The URL itself still works: each refusal above is for what was changed. Then it expires.
    expect((await ff.download(url)).status).toBe(200);
    ff.fx.clock.advance(URL_LIFETIME_MS);
    refusals.push(await ff.download(url));
    const expected = { status: 404, body: FILE_NOT_FOUND };
    const [first] = refusals.map(refusalOf);
    expect(first).toMatchObject(expected);
    for (const refusal of refusals) {
      expect(refusalOf(refusal)).toEqual(first);
    }
    // A session does not stand in for the signature.
    const withSession = await ff.fx.api
      .get(`${FILES_PATH}/${id}/content`)
      .set('Host', CCI_HOST)
      .set('Cookie', ff.cciCookie)
      .expect(404);
    expect(errorOf(withSession)).toEqual(FILE_NOT_FOUND);
  });

  it('logs file ids and error codes, never names, content types, URLs or signatures', async () => {
    const name = 'Invented Person 000-00-0000.txt';
    const contentType = 'application/x-invented-marker';
    const id = uploadedIdOf(
      await ff.cci
        .upload(inventedBytes(10), institutionFile(ff.fx.cci, { name, contentType }))
        .expect(201),
    );
    const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const { signature } = partsOf(url);
    await ff.download(url);
    await ff.download(`${FILES_PATH}/${id}/content?expires=1&signature=${signature}`);
    const refused = await postChunked(
      ff.fx.app.server,
      FILES_PATH,
      {
        Host: CCI_HOST,
        Cookie: ff.cciCookie,
        ...uploadHeaders(institutionFile(ff.fx.cci, { name, contentType })),
      },
      26 * 1024 * 1024,
    );
    expect(refused.status).toBe(413);
    const logged = ff.fx.app.logger.allText();
    expect(logged).toMatch(/payload_too_large/);
    for (const secret of [name, encodeURIComponent(name), contentType, signature, 'expires=']) {
      expect(logged).not.toContain(secret);
    }
  });
});
