import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { FileTooLargeError, type UploadFailure } from './file-errors';

/** Why reading a body stopped before its end. */
type BodyFailure = Exclude<UploadFailure, 'storage_failed'>;

function asBytes(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  throw new TypeError('An upload body yields bytes only');
}

/**
 * An upload's body as it streams to the store: passed on chunk by chunk, never held whole, counted and hashed with
 * SHA-256 on the way. Reading stops with FileTooLargeError at the first chunk that would pass the limit. The source is
 * read without being destroyed when reading stops early, so the request it comes from can still be answered: whoever
 * owns the source drains or closes it.
 */
export class MeteredBody {
  /** The bytes, for the store to read to the end. */
  readonly readable: Readable;
  readonly #hash = createHash('sha256');
  readonly #limit: number;
  #size = 0;
  #failure: BodyFailure | null = null;

  constructor(body: Buffer | Readable, limit: number) {
    this.#limit = limit;
    this.readable = Readable.from(this.#chunks(body), { objectMode: false });
  }

  /** The bytes passed on so far. */
  size(): number {
    return this.#size;
  }

  /** The lowercase hexadecimal SHA-256 of the whole body. Call once, after the store has read it to the end. */
  sha256(): string {
    return this.#hash.digest('hex');
  }

  /** Why reading stopped early, if it did: the body was too large, or its source failed. Null otherwise. */
  failure(): BodyFailure | null {
    return this.#failure;
  }

  /** Counts and hashes a chunk, or throws FileTooLargeError when it would pass the limit. */
  #pass(chunk: Buffer): Buffer {
    if (this.#size + chunk.length > this.#limit) {
      this.#failure = 'payload_too_large';
      throw new FileTooLargeError();
    }
    this.#size += chunk.length;
    this.#hash.update(chunk);
    return chunk;
  }

  async *#chunks(body: Buffer | Readable): AsyncGenerator<Buffer> {
    if (Buffer.isBuffer(body)) {
      yield this.#pass(body);
      return;
    }
    // Not destroyed when the loop ends early: a request destroyed here could not be answered.
    const source: AsyncIterator<unknown> = body.iterator({ destroyOnReturn: false });
    let ended = false;
    try {
      for (;;) {
        let next: IteratorResult<unknown>;
        try {
          next = await source.next();
        } catch (error: unknown) {
          ended = true;
          this.#failure = 'body_failed';
          throw error;
        }
        if (next.done === true) {
          ended = true;
          return;
        }
        yield this.#pass(asBytes(next.value));
      }
    } finally {
      if (!ended) {
        // Stops listening to the source, and leaves it open.
        await source.return?.();
      }
    }
  }
}
