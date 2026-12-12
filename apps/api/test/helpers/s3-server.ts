import { randomBytes } from 'node:crypto';
import {
  HeadBucketCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  type S3Client,
} from '@aws-sdk/client-s3';
import { GenericContainer, Wait } from 'testcontainers';
import { createS3Client, type S3Credentials } from '../../src/platform/files/s3-client';

// SeaweedFS (Apache-2.0), pulled from Docker Hub with no account or token. Its `mini` command runs every SeaweedFS
// server in one container, with an S3 gateway that checks SigV4 signatures and refuses a presigned URL past its
// lifetime ("Request has expired"). Chosen in Task 13 after checking the others: MinIO stopped publishing community
// images in October 2025, LocalStack needs an account token since March 2026, and Adobe S3Mock accepts presigned URLs
// without checking their lifetime or signature.
const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:4.57';
const S3_PORT = 8333;
const BUCKET = 'visionsis-test-files';
const REGION = 'us-east-1';
const KEY_ID_BYTES = 10;
const SECRET_BYTES = 20;
const BUCKET_WAIT_MS = 30_000;
const BUCKET_POLL_MS = 200;

/** An S3-compatible server in a container, with one empty bucket and credentials made for this run. */
export interface S3Server {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly credentials: S3Credentials;
  /** A client of the server with the run's credentials, path-style as the server needs. */
  readonly client: S3Client;
  stop(): Promise<void>;
}

async function waitForBucket(client: S3Client): Promise<void> {
  const deadline = Date.now() + BUCKET_WAIT_MS;
  for (;;) {
    try {
      await client.send(new HeadBucketCommand({ Bucket: BUCKET }));
      return;
    } catch (error: unknown) {
      if (Date.now() > deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, BUCKET_POLL_MS));
    }
  }
}

/** Starts SeaweedFS with the bucket and random credentials, and waits until the bucket answers. */
export async function startS3Server(): Promise<S3Server> {
  const credentials: S3Credentials = {
    accessKeyId: randomBytes(KEY_ID_BYTES).toString('hex'),
    secretAccessKey: randomBytes(SECRET_BYTES).toString('hex'),
  };
  const container = await new GenericContainer(SEAWEEDFS_IMAGE)
    .withCommand(['mini', '-dir=/data', `-bucket=${BUCKET}`])
    .withEnvironment({
      AWS_ACCESS_KEY_ID: credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
    })
    .withExposedPorts(S3_PORT)
    .withWaitStrategy(Wait.forLogMessage(/S3\s+ready/))
    .start();
  const endpoint = `http://${container.getHost()}:${String(container.getMappedPort(S3_PORT))}`;
  const client = createS3Client({ endpoint, region: REGION, forcePathStyle: true }, credentials);
  try {
    await waitForBucket(client);
  } catch (error: unknown) {
    client.destroy();
    await container.stop();
    throw error;
  }
  return {
    endpoint,
    bucket: BUCKET,
    region: REGION,
    credentials,
    client,
    stop: async (): Promise<void> => {
      client.destroy();
      await container.stop();
    },
  };
}

/**
 * Every object key the bucket holds, and every multipart upload left unfinished as multipart:<key>, sorted.
 */
export async function bucketKeys(server: S3Server): Promise<string[]> {
  const objects = await server.client.send(new ListObjectsV2Command({ Bucket: server.bucket }));
  const uploads = await server.client.send(
    new ListMultipartUploadsCommand({ Bucket: server.bucket }),
  );
  return [
    ...(objects.Contents ?? []).map((object) => object.Key ?? ''),
    ...(uploads.Uploads ?? []).map((upload) => `multipart:${upload.Key ?? ''}`),
  ].sort();
}
