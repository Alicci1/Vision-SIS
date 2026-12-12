import type { Readable } from 'node:stream';
import { Injectable, Logger } from '@nestjs/common';
import { failureCodeOf } from '../background/retry';
import { Clock } from '../clock/clock';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import { isUuid, parseFileId, parseInstitutionId, type FileId } from '../ids';
import {
  FileInputError,
  FileNotFoundError,
  FileUploadError,
  type UploadFailure,
} from './file-errors';
import {
  checkUrlLifetime,
  cleanContentType,
  cleanFileName,
  DEFAULT_URL_LIFETIME_SECONDS,
  isFileOwnerType,
  MAX_FILE_BYTES,
  urlExpiry,
  type FileOwnerType,
} from './file-rules';
import { MeteredBody } from './metered-body';
import { ObjectStore, type StorageKey } from './object-store';

/** A file to store: its bytes, what the person called it and says it is, and what it belongs to. */
export interface NewFile {
  readonly name: string;
  readonly contentType: string;
  readonly body: Buffer | Readable;
  /** One of FILE_OWNER_TYPES. */
  readonly ownerType: string;
  /** The owner's id: the school's own for institution. */
  readonly ownerId: string;
}

/** A download URL and when it stops working. */
export interface DownloadUrl {
  readonly url: string;
  readonly expiresAt: Date;
}

/** A stored, live file of the school, as a download serves it. */
export interface DownloadableFile {
  /** Where its bytes are, from the row's own ids: never from an id as a caller spelt it. */
  readonly key: StorageKey;
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

interface CleanFile {
  readonly name: string;
  readonly contentType: string;
  readonly ownerType: FileOwnerType;
  readonly ownerId: string;
}

/** The file's metadata checked and normalised. Throws FileInputError naming the first field that is not valid. */
function cleanNewFile(file: NewFile): CleanFile {
  const name = cleanFileName(file.name);
  if (name === undefined) {
    throw new FileInputError('name');
  }
  const contentType = cleanContentType(file.contentType);
  if (contentType === undefined) {
    throw new FileInputError('contentType');
  }
  if (!isFileOwnerType(file.ownerType)) {
    throw new FileInputError('ownerType');
  }
  if (!isUuid(file.ownerId)) {
    throw new FileInputError('ownerId');
  }
  return { name, contentType, ownerType: file.ownerType, ownerId: file.ownerId.toLowerCase() };
}

/**
 * A school's files: their bytes in the configured store (ObjectStore) under <institutionId>/<fileId>, and everything
 * known about them in platform.file_object. No database connection is held while bytes stream: an upload commits its
 * row pending, streams the bytes, then settles the row in a second short transaction, stored with its size and SHA-256,
 * or failed. Only a stored, live file is ever downloadable. Logs file ids and error codes only: never a name, a content
 * type, a URL or the bytes. Storage keys are always built from the row's own ids, never from an id as a caller spelt it.
 *
 * Inside an event handler or a job, call put with a context of its own, a copy of the handler's ({ ...ctx }), so its
 * rows commit on their own. With the handler's own context, put would join the handler's ambient transaction (see
 * TenantDb.runAsAmbient): its pending row would stay invisible and a connection would be held while the bytes stream,
 * and if the handler then failed, the rollback would remove the row and leave its object in the store with no row.
 */
@Injectable()
export class FileStore {
  private readonly logger = new Logger(FileStore.name);

  constructor(
    private readonly tenantDb: TenantDb,
    private readonly objects: ObjectStore,
    private readonly clock: Clock,
  ) {}

  /**
   * Stores the file for the context's school, recorded as uploaded by its account, and returns its id. Throws
   * FileInputError for metadata that is not valid, FileNotFoundError (owner) for an owner that is not a live one of
   * this school, and FileUploadError for a buffer past MAX_FILE_BYTES, before writing anything. Throws FileUploadError
   * when a streamed body passes MAX_FILE_BYTES or fails while it is read, and the store's own error when the store
   * fails: the row is then left failed.
   */
  async put(ctx: RequestContext, input: NewFile): Promise<{ readonly id: FileId }> {
    const file = cleanNewFile(input);
    if (Buffer.isBuffer(input.body) && input.body.length > MAX_FILE_BYTES) {
      throw new FileUploadError('payload_too_large');
    }
    const key = await this.tenantDb.run(ctx, (trx) => this.insertPending(trx, ctx, file));
    const id = key.fileId;
    const metered = new MeteredBody(input.body, MAX_FILE_BYTES);
    try {
      await this.objects.write(key, metered.readable, {
        name: file.name,
        contentType: file.contentType,
      });
    } catch (error: unknown) {
      // Stops reading the body, so whoever owns it can drain it.
      metered.readable.destroy();
      const failure = metered.failure() ?? 'storage_failed';
      await this.markFailed(ctx, id, failure);
      throw failure === 'storage_failed' ? error : new FileUploadError(failure);
    }
    try {
      await this.tenantDb.run(ctx, (trx) => this.markStored(trx, id, metered));
    } catch (error: unknown) {
      // Best effort: an object left behind is never downloadable, as its row is not stored, and is left for the cleanup
      // of failed uploads (a known gap). The database's failure is the one to report.
      await this.objects.remove(key).catch(() => undefined);
      await this.markFailed(ctx, id, 'storage_failed');
      throw error;
    }
    return { id };
  }

  /**
   * A URL that downloads the stored, live file of the context's school for ttlSeconds (1 to 3600, whole seconds), and
   * when it stops working. Throws FileNotFoundError (file) for any other file, and RangeError for another lifetime.
   */
  async issueDownloadUrl(
    ctx: RequestContext,
    fileId: FileId,
    ttlSeconds = DEFAULT_URL_LIFETIME_SECONDS,
  ): Promise<DownloadUrl> {
    checkUrlLifetime(ttlSeconds);
    const file = await this.findDownloadable(ctx, fileId);
    if (file === null) {
      throw new FileNotFoundError('file');
    }
    const issuedAt = this.clock.now();
    // The row's key: a UUID may be written in either case, and the object is stored under the database's spelling.
    const url = await this.objects.downloadUrl({
      key: file.key,
      issuedAt,
      lifetimeSeconds: ttlSeconds,
    });
    return { url, expiresAt: urlExpiry(issuedAt, ttlSeconds) };
  }

  /** The URL alone of issueDownloadUrl: 300 seconds when no lifetime is given. */
  async getDownloadUrl(
    ctx: RequestContext,
    fileId: FileId,
    ttlSeconds = DEFAULT_URL_LIFETIME_SECONDS,
  ): Promise<string> {
    return (await this.issueDownloadUrl(ctx, fileId, ttlSeconds)).url;
  }

  /** The file, when it is stored, live and the context's school's; null otherwise. */
  async findDownloadable(ctx: RequestContext, fileId: FileId): Promise<DownloadableFile | null> {
    const row = await this.tenantDb.run(ctx, (trx) =>
      trx
        .selectFrom('platform.file_object')
        .select(['id', 'institution_id', 'name', 'content_type', 'size_bytes'])
        .where('id', '=', fileId)
        .where('institution_id', '=', ctx.institutionId)
        .where('status', '=', 'stored')
        .where('archived_at', 'is', null)
        .executeTakeFirst(),
    );
    if (row === undefined) {
      return null;
    }
    return {
      key: { institutionId: parseInstitutionId(row.institution_id), fileId: parseFileId(row.id) },
      name: row.name,
      contentType: row.content_type,
      sizeBytes: Number(row.size_bytes),
    };
  }

  /** Inserts the file's row, pending, and returns its storage key, from the row's own ids. */
  private async insertPending(trx: Tx, ctx: RequestContext, file: CleanFile): Promise<StorageKey> {
    const row = await trx
      .insertInto('platform.file_object')
      .values({
        institution_id: ctx.institutionId,
        owner_type: file.ownerType,
        owner_id: file.ownerId,
        campus_id: await this.campusColumn(trx, ctx, file),
        name: file.name,
        content_type: file.contentType,
        uploaded_by: ctx.accountId,
      })
      .returning(['id', 'institution_id'])
      .executeTakeFirstOrThrow();
    return { institutionId: parseInstitutionId(row.institution_id), fileId: parseFileId(row.id) };
  }

  /**
   * The campus_id of the owner's arc: the campus for a campus owner, null for the school itself. Throws
   * FileNotFoundError (owner) for an owner that is not a live one of the school, archived, unknown or another school's
   * alike.
   */
  private async campusColumn(
    trx: Tx,
    ctx: RequestContext,
    file: CleanFile,
  ): Promise<string | null> {
    switch (file.ownerType) {
      case 'institution':
        if (file.ownerId !== ctx.institutionId) {
          throw new FileNotFoundError('owner');
        }
        return null;
      case 'campus': {
        const campus = await trx
          .selectFrom('platform.campus')
          .select('id')
          .where('id', '=', file.ownerId)
          .where('institution_id', '=', ctx.institutionId)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (campus === undefined) {
          throw new FileNotFoundError('owner');
        }
        return campus.id;
      }
      default: {
        const unknown: never = file.ownerType;
        throw new Error(`Unknown file owner type: ${String(unknown)}`);
      }
    }
  }

  private async markStored(trx: Tx, id: FileId, metered: MeteredBody): Promise<void> {
    const result = await trx
      .updateTable('platform.file_object')
      .set({ status: 'stored', size_bytes: String(metered.size()), sha256: metered.sha256() })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    if (result.numUpdatedRows !== 1n) {
      throw new Error(`File ${id} was no longer pending when its upload ended`);
    }
  }

  /** Leaves the row failed, so it is never downloadable, and logs why. Never throws: the upload's failure is reported. */
  private async markFailed(ctx: RequestContext, id: FileId, failure: UploadFailure): Promise<void> {
    this.logger.warn(`File ${id} was not stored: ${failure}`);
    try {
      await this.tenantDb.run(ctx, (trx) =>
        trx
          .updateTable('platform.file_object')
          .set({ status: 'failed' })
          .where('id', '=', id)
          .where('status', '=', 'pending')
          .execute(),
      );
    } catch (error: unknown) {
      // The row stays pending, which is never downloadable either.
      this.logger.error(`File ${id} could not be marked failed: ${failureCodeOf(error)}`);
    }
  }
}
