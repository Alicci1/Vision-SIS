/** Why an upload did not store its file. Logged with the file's id; never anything about the file itself. */
export type UploadFailure = 'payload_too_large' | 'body_failed' | 'storage_failed';

/** The body of an upload went past MAX_FILE_BYTES: reading stopped at the first byte past it. */
export class FileTooLargeError extends Error {
  constructor() {
    super('The file is larger than the largest file stored');
    this.name = 'FileTooLargeError';
  }
}

/**
 * An upload that did not store its file, for a reason the uploader caused: the body was too large, or it failed while
 * it was read (the client went away). Its row is left failed. A failure of the store itself is rethrown as it is.
 */
export class FileUploadError extends Error {
  constructor(readonly failure: Exclude<UploadFailure, 'storage_failed'>) {
    super(`The upload failed: ${failure}`);
    this.name = 'FileUploadError';
  }
}

/** What a file call names is not at this institution: the owner of a new file, or a file that can be downloaded. */
export class FileNotFoundError extends Error {
  constructor(readonly subject: 'owner' | 'file') {
    super(`No such ${subject} at this institution`);
    this.name = 'FileNotFoundError';
  }
}

/** A field of a new file that is not valid. The message names the field only, never the value. */
export class FileInputError extends Error {
  constructor(readonly field: 'name' | 'contentType' | 'ownerType' | 'ownerId') {
    super(`The file's ${field} is not valid`);
    this.name = 'FileInputError';
  }
}
