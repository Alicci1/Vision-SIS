import type { Server } from 'node:http';
import { connect } from 'node:net';

const HEAD_END = '\r\n\r\n';
const STATUS_LINE = /^HTTP\/1\.[01] (\d{3}) /;

export interface RawResponse {
  readonly status: number;
  /** The status line and headers, as sent. */
  readonly head: string;
  readonly body: string;
}

/**
 * Sends a request exactly as written, for what supertest cannot send (no Host header, or two), and reads the
 * whole response. Each request asks the server to close the connection, so the response ends with it.
 */
export async function sendRaw(
  server: Server,
  requestLines: readonly string[],
): Promise<RawResponse> {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The test server is not listening on a TCP port');
  }
  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(address.port, address.address);
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.on('error', reject);
    socket.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    socket.write(`${[...requestLines, 'Connection: close'].join('\r\n')}${HEAD_END}`);
  });
  const headEnd = raw.indexOf(HEAD_END);
  const head = headEnd === -1 ? raw : raw.slice(0, headEnd);
  const status = STATUS_LINE.exec(head)?.[1];
  if (status === undefined) {
    throw new Error(`Not an HTTP response: ${head.slice(0, 80)}`);
  }
  return {
    status: Number(status),
    head,
    body: headEnd === -1 ? '' : raw.slice(headEnd + HEAD_END.length),
  };
}

/** A raw response body parsed as JSON, typed as unknown until a test checks it. */
export function jsonOf(response: RawResponse): unknown {
  const body: unknown = JSON.parse(response.body);
  return body;
}
