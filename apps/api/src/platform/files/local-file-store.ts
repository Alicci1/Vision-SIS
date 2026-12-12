import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FILES_PATH } from '../http/upload-route';
import type { DownloadClaim, DownloadSignature } from './download-signature';
import { urlExpiry } from './file-rules';
import { ObjectStore, type DownloadUrlRequest, type StorageKey } from './object-store';

// A file being written: renamed into place once whole, so a reader never sees half of one.
const WRITING_SUFFIX = '.part';
// The API's own user alone may open the school directories and read the files, not other users of the host. Windows
// ignores these modes; there the directory's access list decides.
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Files in a directory of the server (FILE_STORE=local), at <directory>/<institutionId>/<fileId>. Paths are built from
 * the two ids alone, both UUIDs the database made, so nothing a person typed reaches the file system. A download is a
 * root-relative URL of the school's own address, served by the file content route and signed (DownloadSignature). The
 * URL holds the file's id, the expiry and the signature only: the route serves the name and type from the file's row,
 * so this store keeps no serving metadata with the bytes.
 */
export class LocalFileStore extends ObjectStore {
  constructor(
    private readonly directory: string,
    private readonly signature: DownloadSignature,
  ) {
    super();
  }

  async write(key: StorageKey, body: Readable): Promise<void> {
    await mkdir(join(this.directory, key.institutionId), {
      recursive: true,
      mode: DIRECTORY_MODE,
    });
    const writing = this.#path(key, WRITING_SUFFIX);
    try {
      // wx: never over a file that is there already.
      await pipeline(body, createWriteStream(writing, { flags: 'wx', mode: FILE_MODE }));
      await rename(writing, this.#path(key));
    } catch (error: unknown) {
      try {
        await rm(writing, { force: true });
      } catch {
        // Left for the cleanup of failed uploads (a known gap); the upload's own failure is the one to report.
      }
      throw error;
    }
  }

  async remove(key: StorageKey): Promise<void> {
    await rm(this.#path(key), { force: true });
  }

  downloadUrl(request: DownloadUrlRequest): Promise<string> {
    const { institutionId, fileId } = request.key;
    const expires = urlExpiry(request.issuedAt, request.lifetimeSeconds).getTime() / 1000;
    const signature = this.signature.sign({ institutionId, fileId, expires });
    return Promise.resolve(
      `${FILES_PATH}/${fileId}/content?expires=${String(expires)}&signature=${signature}`,
    );
  }

  /** True when the signature is the claim's and the claim has not expired by now. */
  allows(claim: DownloadClaim, signature: string, now: Date): boolean {
    return this.signature.verify(claim, signature) && now.getTime() < claim.expires * 1000;
  }

  /** The object's bytes. Throws when the object is not there, before any byte is read. */
  async open(key: StorageKey): Promise<Readable> {
    const handle = await open(this.#path(key), 'r');
    // Closes the file once it is read, or fails.
    return handle.createReadStream();
  }

  #path(key: StorageKey, suffix = ''): string {
    return join(this.directory, key.institutionId, `${key.fileId}${suffix}`);
  }
}
