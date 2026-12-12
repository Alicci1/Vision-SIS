import { createHash, randomBytes } from 'node:crypto';
import { Agent } from 'node:http';
import type { Test } from 'supertest';
import { z } from 'zod';
import { bodyOf } from './app';
import type { Api, AuthFixture } from './auth';
import { query } from './db';
import type { TestInstitution } from './tenancy';

export const FILES_PATH = '/api/v1/files';
export const OCTET_STREAM = 'application/octet-stream';
/** The largest file the API takes: 25 MiB. */
export const MAX_FILE_BYTES = 26_214_400;
export const FILE_NOT_FOUND = { error: 'not_found', message: 'No such file at this institution.' };
export const OWNER_NOT_FOUND = {
  error: 'not_found',
  message: 'No such owner at this institution.',
};
export const PAYLOAD_TOO_LARGE = {
  error: 'payload_too_large',
  message: 'A file may be at most 26214400 bytes (25 MiB).',
};
export const UNSUPPORTED_MEDIA_TYPE = {
  error: 'unsupported_media_type',
  message: 'Unsupported Media Type',
};

/** What an upload says about its file, before the name is percent-encoded. */
export interface FileMeta {
  readonly name: string;
  readonly contentType: string;
  readonly ownerType: string;
  readonly ownerId: string;
}

/** An invented file owned by the institution itself, with what is given changed. */
export function institutionFile(
  institution: TestInstitution,
  changes: Partial<FileMeta> = {},
): FileMeta {
  return {
    name: 'Invented notes.txt',
    contentType: 'text/plain',
    ownerType: 'institution',
    ownerId: institution.id,
    ...changes,
  };
}

/** The headers of an upload of the file: its bytes as application/octet-stream, the name percent-encoded UTF-8. */
export function uploadHeaders(meta: FileMeta): Record<string, string> {
  return {
    'Content-Type': OCTET_STREAM,
    'X-File-Name': encodeURIComponent(meta.name),
    'X-File-Content-Type': meta.contentType,
    'X-File-Owner-Type': meta.ownerType,
    'X-File-Owner-Id': meta.ownerId,
  };
}

/** The file routes, sent at one address with one session. */
export interface FileApi {
  /** POST /files: the bytes, with the headers of the file. */
  upload(body: Buffer, meta: FileMeta): Test;
  /** POST /files with exactly the headers given besides Host and Cookie, for tests of refused requests. */
  uploadWith(body: Buffer | string, headers: Readonly<Record<string, string>>): Test;
  /** GET /files/:id/url. */
  url(id: string): Test;
}

/**
 * The file routes at the host, sent with the Cookie header (none when empty), over connections kept alive as a browser
 * keeps them. Supertest's default asks the server to close each connection after its answer: then an answer the API
 * gives before an upload's body has all arrived, such as 413, can reach the client as a reset instead.
 */
export function fileApi(api: Api, host: string, cookie: string): FileApi {
  const agent = new Agent({ keepAlive: true });
  const at = (test: Test): Test => {
    const sent = test.agent(agent).set('Host', host);
    return cookie === '' ? sent : sent.set('Cookie', cookie);
  };
  const uploadWith = (body: Buffer | string, headers: Readonly<Record<string, string>>): Test => {
    let test = at(api.post(FILES_PATH));
    for (const [name, value] of Object.entries(headers)) {
      test = test.set(name, value);
    }
    return test.send(body);
  };
  return {
    upload: (body, meta) => uploadWith(body, uploadHeaders(meta)),
    uploadWith,
    url: (id) => at(api.get(`${FILES_PATH}/${id}/url`)),
  };
}

const uploadedSchema = z.strictObject({ id: z.uuid() });
const downloadUrlSchema = z.strictObject({ url: z.string().min(1), expiresAt: z.iso.datetime() });

/** The id an upload's response carries. */
export function uploadedIdOf(response: { readonly body: unknown }): string {
  return uploadedSchema.parse(bodyOf(response)).id;
}

/** The download URL and its end that a URL response carries. */
export function downloadUrlOf(response: {
  readonly body: unknown;
}): z.infer<typeof downloadUrlSchema> {
  return downloadUrlSchema.parse(bodyOf(response));
}

const fileRowSchema = z.object({
  id: z.uuid(),
  institution_id: z.uuid(),
  owner_type: z.string(),
  owner_id: z.uuid(),
  campus_id: z.uuid().nullable(),
  name: z.string(),
  content_type: z.string(),
  // pg reads bigint as text.
  size_bytes: z.string().nullable(),
  sha256: z.string().nullable(),
  status: z.string(),
  uploaded_by: z.uuid().nullable(),
  archived_at: z.date().nullable(),
});
/** A row of platform.file_object as stored. */
export type FileRow = z.infer<typeof fileRowSchema>;

const FILE_COLUMNS = `id, institution_id, owner_type, owner_id, campus_id, name, content_type, size_bytes, sha256,
  status, uploaded_by, archived_at`;

/** Every file row of every school, oldest first, read as the superuser. */
export async function allFileRows(fx: Pick<AuthFixture, 'testDb'>): Promise<FileRow[]> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    `select ${FILE_COLUMNS} from platform.file_object order by created_at, id`,
  );
  return z.array(fileRowSchema).parse(rows);
}

/** The file's row, read as the superuser. Throws when there is none. */
export async function fileRowOf(fx: Pick<AuthFixture, 'testDb'>, id: string): Promise<FileRow> {
  const { rows } = await query(
    fx.testDb.adminUrl,
    `select ${FILE_COLUMNS} from platform.file_object where id = $1`,
    [id],
  );
  return fileRowSchema.parse(rows[0]);
}

/** The lowercase hexadecimal SHA-256 of the bytes. */
export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Invented file contents of the size given. */
export function inventedBytes(size: number): Buffer {
  return randomBytes(size);
}
