import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { OnApplicationShutdown } from '@nestjs/common';
import { attachmentDisposition } from './file-rules';
import {
  ObjectStore,
  storageKeyText,
  type DownloadUrlRequest,
  type ObjectServing,
  type StorageKey,
} from './object-store';

// S3's smallest multipart part. With one part in flight, an upload holds about one part in memory, never the whole file.
const PART_BYTES = 5 * 1024 * 1024;
const PARTS_IN_FLIGHT = 1;
const NO_CACHING = 'private, no-store';

/**
 * Files in an S3 bucket (FILE_STORE=s3), under the key <institutionId>/<fileId>. A body of unknown length is sent in
 * multipart parts as it streams. Each object keeps how it is served as its own metadata: its type, an attachment
 * disposition with the file's name, and no caching. So a download is a presigned GET that names the object by its key
 * alone, with no response overrides: no name or type in a URL, which ends up in browser histories, proxy logs and S3
 * access logs. S3 itself refuses the URL once its lifetime has passed. S3 encrypts every new object at rest.
 */
export class S3FileStore extends ObjectStore implements OnApplicationShutdown {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {
    super();
  }

  async write(key: StorageKey, body: Readable, serving: ObjectServing): Promise<void> {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: storageKeyText(key),
        Body: body,
        // Request headers of the upload, not part of its URL.
        ContentType: serving.contentType,
        ContentDisposition: attachmentDisposition(serving.name),
        CacheControl: NO_CACHING,
      },
      partSize: PART_BYTES,
      queueSize: PARTS_IN_FLIGHT,
      // An unfinished multipart upload is aborted, its parts removed.
      leavePartsOnError: false,
    });
    try {
      await upload.done();
    } catch (error: unknown) {
      // A failure after S3 completed the object, such as a lost answer, would leave it behind.
      try {
        await this.remove(key);
      } catch {
        // Left for the cleanup of failed uploads (a known gap); the upload's own failure is the one to report.
      }
      throw error;
    }
  }

  async remove(key: StorageKey): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: storageKeyText(key) }),
    );
  }

  async downloadUrl(request: DownloadUrlRequest): Promise<string> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: storageKeyText(request.key) });
    // Signed at the app's time, so the URL ends when expiresAt says.
    return getSignedUrl(this.client, command, {
      expiresIn: request.lifetimeSeconds,
      signingDate: request.issuedAt,
    });
  }

  onApplicationShutdown(): void {
    this.client.destroy();
  }
}
