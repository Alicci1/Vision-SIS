// How an upload's bytes are read, in the local store (Task 13, R4 and R5). A declared length past 25 MiB is answered
// 413 before any of the body is read and before any row is written. A chunked body is counted as it streams: exactly
// 25 MiB is taken, one byte more is 413, its row left failed and nothing left in the store. No database connection is
// held while the bytes stream, so slow uploads cannot take the pool; an upload the client abandons is left failed.
import { connect, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FileUploadError } from '../src/platform/files/file-errors';
import { FileStore } from '../src/platform/files/file-store';
import { errorOf, memberCtx } from './helpers/access';
import { CCI_HOST } from './helpers/auth';
import { query } from './helpers/db';
import { startFileFixture, type FileFixture } from './helpers/file-stores';
import {
  allFileRows,
  downloadUrlOf,
  FILE_NOT_FOUND,
  fileRowOf,
  FILES_PATH,
  institutionFile,
  inventedBytes,
  MAX_FILE_BYTES,
  PAYLOAD_TOO_LARGE,
  sha256Hex,
  uploadedIdOf,
  uploadHeaders,
  type FileRow,
} from './helpers/files';
import {
  chunkAt,
  chunkedBody,
  CHUNK_BYTES,
  jsonBodyOf,
  postChunked,
  startChunkedPost,
} from './helpers/http-stream';
import { jsonOf, sendRaw } from './helpers/raw-http';

// More uploads at once than the app's pool has connections (pg's default, 10).
const SLOW_UPLOADS = 12;
const WAIT_MS = 15_000;
const POLL_MS = 50;
// A body 2 MiB past the limit, and how long a write may wait before the connection counts as stalled.
const PAST_LIMIT_BYTES = MAX_FILE_BYTES + 2 * 1024 * 1024;
const STALL_MS = 5_000;

const countSchema = z.object({ n: z.number() });

describe('streaming an upload', () => {
  let ff: FileFixture;

  beforeAll(async () => {
    ff = await startFileFixture('local');
  });

  afterAll(async () => {
    await ff.close();
  });

  function headers(): Record<string, string> {
    return { Host: CCI_HOST, Cookie: ff.cciCookie, ...uploadHeaders(institutionFile(ff.fx.cci)) };
  }

  /** The rows written since the ids given were all there were. */
  async function rowsAfter(before: readonly FileRow[]): Promise<FileRow[]> {
    const known = new Set(before.map((row) => row.id));
    return (await allFileRows(ff.fx)).filter((row) => !known.has(row.id));
  }

  /** A raw connection to the test server. */
  function openSocket(): Socket {
    const address = ff.fx.app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('The test server is not listening on a TCP port');
    }
    return connect(address.port, address.address);
  }

  /** Waits for the socket to take more: true when it does, false when it closes or STALL_MS pass first. */
  async function drained(socket: Socket): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const done = (result: boolean): void => {
        clearTimeout(timer);
        socket.off('drain', onDrain);
        socket.off('close', onClose);
        resolve(result);
      };
      const onDrain = (): void => {
        done(true);
      };
      const onClose = (): void => {
        done(false);
      };
      const timer = setTimeout(onClose, STALL_MS);
      socket.on('drain', onDrain);
      socket.on('close', onClose);
    });
  }

  /** Waits for the server to close the socket, or closes it after STALL_MS. */
  async function closed(socket: Socket): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        socket.destroy();
      }, STALL_MS);
      socket.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Waits until the check passes, polling, or fails after WAIT_MS. */
  async function waitUntil(check: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    while (!(await check())) {
      if (Date.now() > deadline) {
        throw new Error('Gave up waiting');
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  it('answers a declared length past 25 MiB with 413 before any of the body is sent', async () => {
    const before = await allFileRows(ff.fx);
    // Only the head: the body never comes, so an answer proves it was not waited for.
    const response = await sendRaw(ff.fx.app.server, [
      `POST ${FILES_PATH} HTTP/1.1`,
      ...Object.entries(headers()).map(([name, value]) => `${name}: ${value}`),
      `Content-Length: ${String(MAX_FILE_BYTES + 1)}`,
    ]);
    expect(response.status).toBe(413);
    expect(jsonOf(response)).toEqual(PAYLOAD_TOO_LARGE);
    expect(await rowsAfter(before)).toEqual([]);
  });

  it('takes a chunked body of exactly 25 MiB', async () => {
    const response = await postChunked(ff.fx.app.server, FILES_PATH, headers(), MAX_FILE_BYTES);
    expect(response.status).toBe(201);
    const id = uploadedIdOf({ body: jsonBodyOf(response) });
    expect(await fileRowOf(ff.fx, id)).toMatchObject({
      status: 'stored',
      size_bytes: String(MAX_FILE_BYTES),
      sha256: sha256Hex(chunkedBody(MAX_FILE_BYTES)),
    });
  });

  it('refuses a chunked body one byte past 25 MiB: 413, its row failed, no file left', async () => {
    const before = await allFileRows(ff.fx);
    const keys = await ff.storedKeys();
    const response = await postChunked(ff.fx.app.server, FILES_PATH, headers(), MAX_FILE_BYTES + 1);
    expect(response.status).toBe(413);
    expect(jsonBodyOf(response)).toEqual(PAYLOAD_TOO_LARGE);
    const added = await rowsAfter(before);
    expect(added.map((row) => row.status)).toEqual(['failed']);
    expect(await ff.storedKeys()).toEqual(keys);
    // A failed file is never downloadable.
    for (const row of added) {
      expect(errorOf(await ff.cci.url(row.id).expect(404))).toEqual(FILE_NOT_FOUND);
    }
  });

  it('refuses a buffer past 25 MiB given to FileStore before writing a row', async () => {
    const before = await allFileRows(ff.fx);
    const put = ff.fx.app.get(FileStore).put(memberCtx(ff.cciMember, ff.fx.cci), {
      ...institutionFile(ff.fx.cci),
      body: Buffer.alloc(MAX_FILE_BYTES + 1),
    });
    await expect(put).rejects.toBeInstanceOf(FileUploadError);
    expect(await rowsAfter(before)).toEqual([]);
  });

  // The client here keeps sending after the 413, as one that does not watch for an early answer does.
  it('reads and drops the rest of a body refused mid-stream, so the connection serves the next request', async () => {
    const stored = uploadedIdOf(
      await ff.cci.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(201),
    );
    const socket = openSocket();
    let raw = '';
    socket.on('data', (chunk: Buffer) => {
      raw += chunk.toString('latin1');
    });
    socket.on('error', () => undefined);
    const head = Object.entries(headers()).map(([name, value]) => `${name}: ${value}`);
    socket.write(
      `${[`POST ${FILES_PATH} HTTP/1.1`, ...head, 'Transfer-Encoding: chunked'].join('\r\n')}\r\n\r\n`,
    );
    // The whole body, 2 MiB past the limit, whatever the answer. A server that stops reading stalls it.
    let stalled = false;
    for (let sent = 0; sent < PAST_LIMIT_BYTES && !stalled; sent += CHUNK_BYTES) {
      const size = Math.min(CHUNK_BYTES, PAST_LIMIT_BYTES - sent);
      const frame = Buffer.concat([
        Buffer.from(`${size.toString(16)}\r\n`),
        chunkAt(sent, size),
        Buffer.from('\r\n'),
      ]);
      if (!socket.write(frame)) {
        stalled = !(await drained(socket));
      }
    }
    // The end of the chunked body, then a second request on the same connection.
    socket.write('0\r\n\r\n');
    socket.write(
      `GET ${FILES_PATH}/${stored}/url HTTP/1.1\r\nHost: ${CCI_HOST}\r\nCookie: ${ff.cciCookie}\r\nConnection: close\r\n\r\n`,
    );
    await closed(socket);
    expect(stalled).toBe(false);
    expect([...raw.matchAll(/HTTP\/1\.1 (\d{3}) /g)].map((match) => match[1])).toEqual([
      '413',
      '200',
    ]);
  });

  it('holds no database connection while bytes stream, so slow uploads leave the pool free', async () => {
    const stored = uploadedIdOf(
      await ff.cci.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(201),
    );
    const before = await allFileRows(ff.fx);
    const uploads = Array.from({ length: SLOW_UPLOADS }, () =>
      startChunkedPost(ff.fx.app.server, FILES_PATH, headers()),
    );
    for (const upload of uploads) {
      await upload.write(chunkAt(0, CHUNK_BYTES));
    }
    // Every upload has its pending row, committed, and is now waiting on its client for more bytes.
    await waitUntil(async () => (await rowsAfter(before)).length === SLOW_UPLOADS);
    expect((await rowsAfter(before)).every((row) => row.status === 'pending')).toBe(true);
    const { rows } = await query(
      ff.fx.testDb.adminUrl,
      `select count(*)::int as n from pg_stat_activity
       where usename = 'visionsis_app' and state <> 'idle'`,
    );
    expect(countSchema.parse(rows[0]).n).toBe(0);
    // A bystander's request still gets a connection at once. A pending file is not downloadable.
    downloadUrlOf(await ff.cci.url(stored).expect(200));
    const [pending] = await rowsAfter(before);
    expect(errorOf(await ff.cci.url(pending?.id ?? '').expect(404))).toEqual(FILE_NOT_FOUND);
    for (const upload of uploads) {
      await upload.write(chunkAt(CHUNK_BYTES, 10));
    }
    const responses = await Promise.all(uploads.map(async (upload) => upload.finish()));
    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: SLOW_UPLOADS }, () => 201),
    );
    expect((await rowsAfter(before)).map((row) => [row.status, row.size_bytes])).toEqual(
      Array.from({ length: SLOW_UPLOADS }, () => ['stored', String(CHUNK_BYTES + 10)]),
    );
  });

  it('leaves an upload the client abandons failed, with no file left', async () => {
    const before = await allFileRows(ff.fx);
    const keys = await ff.storedKeys();
    const upload = startChunkedPost(ff.fx.app.server, FILES_PATH, headers());
    for (let offset = 0; offset < 3 * CHUNK_BYTES; offset += CHUNK_BYTES) {
      await upload.write(chunkAt(offset, CHUNK_BYTES));
    }
    await waitUntil(async () => (await rowsAfter(before)).length === 1);
    upload.abort();
    await waitUntil(async () => (await rowsAfter(before))[0]?.status === 'failed');
    expect(await ff.storedKeys()).toEqual(keys);
    expect(ff.fx.app.logger.textAt('warn')).toMatch(/body_failed/);
  });
});
