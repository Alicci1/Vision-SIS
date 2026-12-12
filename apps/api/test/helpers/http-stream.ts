import {
  Agent,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from 'node:http';

export interface StreamedResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** A response body parsed as JSON, typed as unknown until a test checks it. */
export function jsonBodyOf(response: StreamedResponse): unknown {
  const body: unknown = JSON.parse(response.body.toString('utf8'));
  return body;
}

/** The test server's local address. */
function addressOf(server: Server): { readonly host: string; readonly port: number } {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The test server is not listening on a TCP port');
  }
  return { host: address.address, port: address.port };
}

/** Reads a whole response, its body as bytes. */
async function collect(res: IncomingMessage): Promise<StreamedResponse> {
  const chunks: Buffer[] = [];
  for await (const chunk of res) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) };
}

/** GETs a path from the test server with the headers given (the Host header among them), the body as bytes. */
export async function getBytes(
  server: Server,
  path: string,
  headers: Readonly<Record<string, string>>,
): Promise<StreamedResponse> {
  const { host, port } = addressOf(server);
  return new Promise<StreamedResponse>((resolve, reject) => {
    const req = request({ host, port, path, method: 'GET', headers: { ...headers }, agent: false });
    req.on('response', (res) => {
      collect(res).then(resolve, reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** A POST whose body the test sends chunk by chunk, with no Content-Length (Transfer-Encoding: chunked). */
export interface ChunkedPost {
  /** Sends one chunk, waiting while the connection is full. False once the server has answered. */
  write(chunk: Buffer): Promise<boolean>;
  /** Ends the body and waits for the response. */
  finish(): Promise<StreamedResponse>;
  /** The response, as soon as the server answers, even before the body has ended. */
  readonly response: Promise<StreamedResponse>;
  /** True once the server has answered. */
  answered(): boolean;
  /** Drops the connection in the middle of the body, as a client that gives up does. */
  abort(): void;
}

/**
 * Starts a chunked POST to the test server with the headers given (the Host header among them), on a connection kept
 * alive as a browser keeps it, so an answer the server gives before the body ends is read rather than reset.
 */
export function startChunkedPost(
  server: Server,
  path: string,
  headers: Readonly<Record<string, string>>,
): ChunkedPost {
  const { host, port } = addressOf(server);
  const agent = new Agent({ keepAlive: true });
  const req = request({
    host,
    port,
    path,
    method: 'POST',
    headers: { ...headers, 'Transfer-Encoding': 'chunked' },
    agent,
  });
  let isAnswered = false;
  const response = new Promise<StreamedResponse>((resolve, reject) => {
    req.on('response', (res) => {
      isAnswered = true;
      collect(res).then(resolve, reject);
    });
    req.on('error', reject);
  });
  // The connection is this post's alone: closed once the answer is read, or the post fails. A test that aborts never
  // reads the response: its rejection is expected.
  void response
    .finally(() => {
      agent.destroy();
    })
    .catch(() => undefined);
  const waitForRoom = async (): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        req.off('drain', done);
        req.off('close', done);
        resolve();
      };
      req.on('drain', done);
      req.on('close', done);
    });
  return {
    write: async (chunk) => {
      if (isAnswered || req.destroyed) {
        return false;
      }
      if (!req.write(chunk)) {
        await waitForRoom();
      }
      return !isAnswered;
    },
    finish: async () => {
      req.end();
      return response;
    },
    response,
    answered: () => isAnswered,
    abort: () => {
      req.destroy();
    },
  };
}

/** The chunk size the helpers send bodies in. */
export const CHUNK_BYTES = 64 * 1024;
// A prime, so the invented bytes do not repeat in step with the chunk size.
const FILL_CYCLE = 251;

/** The invented chunk the helpers send at an offset of a body. */
export function chunkAt(offset: number, size: number): Buffer {
  return Buffer.alloc(size, offset % FILL_CYCLE);
}

/** The whole body postChunked sends for totalBytes, to compare what was stored with. */
export function chunkedBody(totalBytes: number): Buffer {
  const chunks: Buffer[] = [];
  for (let sent = 0; sent < totalBytes; sent += CHUNK_BYTES) {
    chunks.push(chunkAt(sent, Math.min(CHUNK_BYTES, totalBytes - sent)));
  }
  return Buffer.concat(chunks);
}

/**
 * Sends a body of exactly totalBytes invented bytes chunked, stopping early if the server answers first, then waits for
 * the response.
 */
export async function postChunked(
  server: Server,
  path: string,
  headers: Readonly<Record<string, string>>,
  totalBytes: number,
): Promise<StreamedResponse> {
  const post = startChunkedPost(server, path, headers);
  for (let sent = 0; sent < totalBytes; sent += CHUNK_BYTES) {
    if (!(await post.write(chunkAt(sent, Math.min(CHUNK_BYTES, totalBytes - sent))))) {
      break;
    }
  }
  return post.finish();
}
