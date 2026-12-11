import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestApp } from './app';

/** Sockets opened at once while preparing a burst: few enough that the server's listen backlog refuses none. */
const SOCKETS_PER_BATCH = 40;
const CONNECT_ATTEMPTS = 50;
const CONNECT_RETRY_MS = 20;
const STATUS_LINE = /^HTTP\/1\.1 (\d{3})/;
/** The status given for a request that got no HTTP answer. */
export const NO_ANSWER = 0;

/** A JSON POST written by hand on a socket of its own. */
export interface RawPost {
  readonly path: string;
  readonly host: string;
  readonly body: unknown;
}

async function openOnce(port: number, host: string): Promise<Socket | null> {
  return new Promise<Socket | null>((resolve) => {
    const socket = connect(port, host);
    socket.once('connect', () => {
      socket.removeAllListeners('error');
      resolve(socket);
    });
    socket.once('error', () => {
      resolve(null);
    });
  });
}

async function open(port: number, host: string): Promise<Socket> {
  for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt += 1) {
    const socket = await openOnce(port, host);
    if (socket !== null) {
      return socket;
    }
    await sleep(CONNECT_RETRY_MS);
  }
  throw new Error('Could not connect to the API');
}

/** Writes the request, then gives the answer's status once the server closes the socket. */
async function send(socket: Socket, request: RawPost): Promise<number> {
  return new Promise<number>((resolve) => {
    const chunks: Buffer[] = [];
    const finish = (status: number): void => {
      socket.destroy();
      resolve(status);
    };
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.on('error', () => {
      finish(NO_ANSWER);
    });
    socket.on('end', () => {
      const status = STATUS_LINE.exec(Buffer.concat(chunks).toString('utf8'))?.[1];
      finish(status === undefined ? NO_ANSWER : Number(status));
    });
    const body = JSON.stringify(request.body);
    socket.write(
      [
        `POST ${request.path} HTTP/1.1`,
        `Host: ${request.host}`,
        'Content-Type: application/json',
        `Content-Length: ${String(Buffer.byteLength(body))}`,
        'Connection: close',
        '',
        body,
      ].join('\r\n'),
    );
  });
}

/**
 * Opens one socket per request first, a batch at a time, then gives a function that writes every request at once and
 * resolves with their statuses in the order given. Hundreds of requests started at once through supertest would be
 * refused by the listen backlog on some systems; sockets opened beforehand are not.
 */
export async function prepareBurst(
  app: TestApp,
  requests: readonly RawPost[],
): Promise<() => Promise<number[]>> {
  const address = app.server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected the API to listen on a port');
  }
  const sockets: Socket[] = [];
  for (let start = 0; start < requests.length; start += SOCKETS_PER_BATCH) {
    const batch = requests.slice(start, start + SOCKETS_PER_BATCH);
    sockets.push(...(await Promise.all(batch.map(() => open(address.port, address.address)))));
  }
  return () =>
    Promise.all(
      requests.map((request, index) => {
        const socket = sockets[index];
        if (socket === undefined) {
          throw new Error('Expected one socket per request');
        }
        return send(socket, request);
      }),
    );
}
