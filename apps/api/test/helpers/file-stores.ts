import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { createS3Client } from '../../src/platform/files/s3-client';
import { signedInWith } from './access';
import { overrideProvider } from './app';
import { CCI_HOST, OAK_HOST, startAuthFixture, type AuthFixture, type TestAccount } from './auth';
import { RealTimeClock } from './clock';
import { fileApi, type FileApi } from './files';
import { getBytes, type StreamedResponse } from './http-stream';
import { bucketKeys, startS3Server, type S3Server } from './s3-server';

/** The two stores files can be kept in. */
export type StoreKind = 'local' | 's3';
export const STORE_KINDS: readonly StoreKind[] = ['local', 's3'];

/** The API over one file store, with a member of each school who may upload files and get their URLs. */
export interface FileFixture {
  readonly fx: AuthFixture;
  readonly kind: StoreKind;
  /** A member of CCI holding platform.file.read and platform.file.write institution-wide, signed in at CCI. */
  readonly cciMember: TestAccount;
  /** The Cookie header of the CCI member's session, for requests sent without supertest. */
  readonly cciCookie: string;
  readonly cci: FileApi;
  /** The same at Oak. */
  readonly oak: FileApi;
  /** The local store's directory; null for S3. */
  readonly directory: string | null;
  /**
   * Every object the store holds, and anything it left half-written (a file in the local directory, an unfinished
   * multipart upload in S3), as keys relative to the store such as <institutionId>/<fileId>, sorted.
   */
  storedKeys(): Promise<string[]>;
  /**
   * Fetches a download URL as a browser would: a root-relative one from the API at the host (CCI's when absent), with no
   * session; an absolute one as it is.
   */
  download(url: string, host?: string): Promise<StreamedResponse>;
  close(): Promise<void>;
}

const FILE_KEYS = ['platform.file.read', 'platform.file.write'] as const;

/** Every file under the directory, as paths relative to it written with /, sorted. */
async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

async function fetchBytes(url: string): Promise<StreamedResponse> {
  const response = await fetch(url);
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: Buffer.from(await response.arrayBuffer()),
  };
}

interface StoreSetup {
  readonly fx: AuthFixture;
  readonly directory: string | null;
  readonly s3: S3Server | null;
}

async function startStore(kind: StoreKind): Promise<StoreSetup> {
  if (kind === 'local') {
    const directory = await mkdtemp(join(tmpdir(), 'visionsis-files-'));
    try {
      const fx = await startAuthFixture([], {
        env: { FILE_STORE: 'local', FILE_STORE_DIR: directory },
      });
      return { fx, directory, s3: null };
    } catch (error: unknown) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  const s3 = await startS3Server();
  try {
    const fx = await startAuthFixture([], {
      env: {
        FILE_STORE: 's3',
        S3_ENDPOINT: s3.endpoint,
        S3_BUCKET: s3.bucket,
        S3_REGION: s3.region,
        S3_FORCE_PATH_STYLE: 'true',
      },
      // The S3 server checks a presigned URL's lifetime against real time, and the URL is signed at the app's time.
      clock: new RealTimeClock(),
      // The app's client takes its credentials from the SDK's default chain; the test hands them over directly.
      overrides: [
        overrideProvider(
          S3Client,
          createS3Client(
            { endpoint: s3.endpoint, region: s3.region, forcePathStyle: true },
            s3.credentials,
          ),
        ),
      ],
    });
    return { fx, directory: null, s3 };
  } catch (error: unknown) {
    await s3.stop();
    throw error;
  }
}

/** Starts the API over a store of the kind given, and signs in a member of each school with both file keys. */
export async function startFileFixture(kind: StoreKind): Promise<FileFixture> {
  const { fx, directory, s3 } = await startStore(kind);
  const close = async (): Promise<void> => {
    try {
      await fx.close();
    } finally {
      await s3?.stop();
      if (directory !== null) {
        await rm(directory, { recursive: true, force: true });
      }
    }
  };
  try {
    const cci = await signedInWith(fx, {
      institution: fx.cci,
      host: CCI_HOST,
      permissions: FILE_KEYS,
    });
    const oak = await signedInWith(fx, {
      institution: fx.oak,
      host: OAK_HOST,
      permissions: FILE_KEYS,
    });
    return {
      fx,
      kind,
      cciMember: cci.account,
      cciCookie: cci.cookie,
      cci: fileApi(fx.api, CCI_HOST, cci.cookie),
      oak: fileApi(fx.api, OAK_HOST, oak.cookie),
      directory,
      storedKeys: async () => {
        if (directory !== null) {
          return filesUnder(directory);
        }
        return s3 === null ? [] : bucketKeys(s3);
      },
      download: async (url, host = CCI_HOST) =>
        url.startsWith('/') ? getBytes(fx.app.server, url, { Host: host }) : fetchBytes(url),
      close,
    };
  } catch (error: unknown) {
    await close();
    throw error;
  }
}
