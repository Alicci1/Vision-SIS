import type { Readable } from 'node:stream';
import type { FileId, InstitutionId } from '../ids';

/**
 * Where a file's bytes are kept: under the school's id and the file's id, both database UUIDs, and nothing else. The
 * key is written <institutionId>/<fileId>; a name a person gave never becomes part of it.
 */
export interface StorageKey {
  readonly institutionId: InstitutionId;
  readonly fileId: FileId;
}

/** The key as the store writes it: <institutionId>/<fileId>. */
export function storageKeyText(key: StorageKey): string {
  return `${key.institutionId}/${key.fileId}`;
}

/**
 * How the object is served, from the file's row. Neither ever changes once the row is written, so a store may keep them
 * with the object. Never part of a key, a path or a URL.
 */
export interface ObjectServing {
  /** The name to save the file under. */
  readonly name: string;
  /** The type to serve the file as. */
  readonly contentType: string;
}

/** What a download URL is for: one stored object, and how long the URL works. */
export interface DownloadUrlRequest {
  readonly key: StorageKey;
  /** When the URL is issued, by the app's clock. */
  readonly issuedAt: Date;
  /** How long it works, in whole seconds, from the whole second it is issued in (see urlExpiry). */
  readonly lifetimeSeconds: number;
}

/**
 * The bytes of files: a local directory or an S3 bucket, chosen by FILE_STORE. Knows nothing of owners or schools
 * beyond the key. FileStore keeps everything else, in the database.
 */
export abstract class ObjectStore {
  /**
   * Writes the body, read to its end, as the object under the key, to be served as the serving says. On any failure,
   * its own or the body's, removes what it wrote of the object, then rejects with the failure.
   */
  abstract write(key: StorageKey, body: Readable, serving: ObjectServing): Promise<void>;

  /** Removes the object under the key, if there is one. */
  abstract remove(key: StorageKey): Promise<void>;

  /**
   * A URL that downloads the object as an attachment with its name and type, until its lifetime ends. The URL names the
   * object by its key alone: a name may hold personal data, and URLs end up in histories and logs.
   */
  abstract downloadUrl(request: DownloadUrlRequest): Promise<string>;
}
