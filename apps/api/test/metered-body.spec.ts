// How an upload's body is read (Task 13, R4 and R5): passed on as it streams, counted and hashed on the way, never held
// whole. Past the limit, reading stops with FileTooLargeError and the source is left open, so the API can still answer
// on its connection; a source that fails is told apart from a body that was too large.
import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { FileTooLargeError } from '../src/platform/files/file-errors';
import { MeteredBody } from '../src/platform/files/metered-body';

async function readAll(readable: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of readable) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('MeteredBody', () => {
  it.each([
    ['a buffer', (bytes: Buffer): Buffer | Readable => bytes],
    [
      'a stream',
      (bytes: Buffer): Buffer | Readable =>
        Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]),
    ],
  ])('passes %s on, counting and hashing it', async (_case, bodyOf) => {
    const bytes = Buffer.from('invented contents');
    const metered = new MeteredBody(bodyOf(bytes), 100);
    expect((await readAll(metered.readable)).equals(bytes)).toBe(true);
    expect(metered.size()).toBe(bytes.length);
    expect(metered.sha256()).toBe(sha256(bytes));
    expect(metered.failure()).toBeNull();
  });

  it('takes a body of exactly the limit', async () => {
    const metered = new MeteredBody(Buffer.alloc(10), 10);
    expect((await readAll(metered.readable)).length).toBe(10);
    expect(metered.failure()).toBeNull();
  });

  it('stops at the first byte past the limit, and leaves the source open', async () => {
    const source = new PassThrough();
    source.write(Buffer.alloc(6));
    source.write(Buffer.alloc(5));
    const metered = new MeteredBody(source, 10);
    await expect(readAll(metered.readable)).rejects.toBeInstanceOf(FileTooLargeError);
    expect(metered.failure()).toBe('payload_too_large');
    expect(source.destroyed).toBe(false);
  });

  it('tells a source that fails apart from a body that is too large', async () => {
    const source = new PassThrough();
    source.write(Buffer.alloc(4));
    const metered = new MeteredBody(source, 10);
    const reading = readAll(metered.readable);
    source.destroy(new Error('invented connection reset'));
    await expect(reading).rejects.toThrow('invented connection reset');
    expect(metered.failure()).toBe('body_failed');
  });
});
