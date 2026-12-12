// Files in the S3 store (FILE_STORE=s3), against an S3-compatible server in a container (SeaweedFS, see
// helpers/s3-server.ts): the behaviour every store shares (helpers/file-behaviour.ts), and the S3 store's own
// download, a presigned GET of the object under <institutionId>/<fileId> that the server itself refuses once its
// lifetime has passed, in real time. The object keeps its type and its attachment name as its own metadata, so the URL
// carries neither. Not verified against AWS S3 itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileStore } from '../src/platform/files/file-store';
import { parseFileId } from '../src/platform/ids';
import { memberCtx } from './helpers/access';
import { fileStoreBehaviour, wholeSecond } from './helpers/file-behaviour';
import { startFileFixture, type FileFixture } from './helpers/file-stores';
import { downloadUrlOf, institutionFile, inventedBytes, uploadedIdOf } from './helpers/files';

const EXPIRY_POLL_MS = 250;
const EXPIRY_WAIT_MS = 15_000;
// Issued this early in a second, a one-second URL lives long enough to be fetched once first.
const EARLY_IN_SECOND_MS = 100;

/** The URL with every layer of percent-encoding undone, as a log reader could. */
function fullyDecoded(url: string): string {
  let text = url;
  for (let previous = ''; previous !== text;) {
    previous = text;
    text = decodeURIComponent(text);
  }
  return text;
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe('the S3 file store', () => {
  let ff: FileFixture;

  beforeAll(async () => {
    ff = await startFileFixture('s3');
  });

  afterAll(async () => {
    await ff.close();
  });

  fileStoreBehaviour(() => ff);

  // A URL ends up in browser history, proxy logs and S3 access logs, and a name may hold personal data: the name and
  // the type are the object's own metadata, so the URL carries neither.
  it.each([
    [
      'Invented Person 000-00-0000.txt',
      "attachment; filename*=UTF-8''Invented%20Person%20000-00-0000.txt",
    ],
    [
      '学生の成績 (Ünïcödé).pdf',
      "attachment; filename*=UTF-8''%E5%AD%A6%E7%94%9F%E3%81%AE%E6%88%90%E7%B8%BE%20%28%C3%9Cn%C3%AFc%C3%B6d%C3%A9%29.pdf",
    ],
    ['../../etc/passwd', "attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd"],
  ])(
    'keeps the name %j out of the download URL, which still downloads it as an attachment',
    async (name, disposition) => {
      const contentType = 'application/x-invented-marker';
      const bytes = inventedBytes(24);
      const id = uploadedIdOf(
        await ff.cci.upload(bytes, institutionFile(ff.fx.cci, { name, contentType })).expect(201),
      );
      const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
      const parsed = new URL(url);
      expect([...parsed.searchParams.keys()].filter((key) => /^response-/i.test(key))).toEqual([]);
      const decoded = fullyDecoded(url);
      for (const marker of [name, encodeURIComponent(name), disposition, contentType]) {
        expect(url).not.toContain(marker);
        expect(decoded).not.toContain(marker);
      }
      const downloaded = await ff.download(url);
      expect(downloaded.status).toBe(200);
      expect(downloaded.body.equals(bytes)).toBe(true);
      expect(downloaded.headers).toMatchObject({
        'content-type': contentType,
        'content-disposition': disposition,
      });
    },
  );

  it('presigns a GET of the object by its key, served with its stored type, its name as an attachment and no caching', async () => {
    const bytes = inventedBytes(32);
    const meta = institutionFile(ff.fx.cci, {
      name: 'Invented page.html',
      contentType: 'text/html',
    });
    const id = uploadedIdOf(await ff.cci.upload(bytes, meta).expect(201));
    const { url } = downloadUrlOf(await ff.cci.url(id).expect(200));
    const parsed = new URL(url);
    expect(parsed.pathname).toBe(`/visionsis-test-files/${ff.fx.cci.id}/${id}`);
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('300');
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.equals(bytes)).toBe(true);
    expect(downloaded.headers).toMatchObject({
      'content-type': 'text/html',
      'content-disposition': "attachment; filename*=UTF-8''Invented%20page.html",
      'cache-control': 'private, no-store',
    });
  });

  it('stops a URL working once its lifetime of one second has passed, in real time', async () => {
    const id = uploadedIdOf(
      await ff.cci.upload(inventedBytes(16), institutionFile(ff.fx.cci)).expect(201),
    );
    const files = ff.fx.app.get(FileStore);
    while (Date.now() % 1000 > EARLY_IN_SECOND_MS) {
      await sleep(10);
    }
    const issuedAt = Date.now();
    const url = await files.getDownloadUrl(memberCtx(ff.cciMember, ff.fx.cci), parseFileId(id), 1);
    expect((await ff.download(url)).status).toBe(200);
    // The server ends it a second after the whole second it was signed in.
    await sleep(wholeSecond(issuedAt) + 1000 - Date.now() + EXPIRY_POLL_MS);
    const deadline = Date.now() + EXPIRY_WAIT_MS;
    let status = (await ff.download(url)).status;
    while (status === 200 && Date.now() < deadline) {
      await sleep(EXPIRY_POLL_MS);
      status = (await ff.download(url)).status;
    }
    expect(status).toBe(403);
  });
});
