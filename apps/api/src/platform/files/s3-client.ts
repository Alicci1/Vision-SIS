import { S3Client } from '@aws-sdk/client-s3';

/** Where the S3 store's bucket is reached. */
export interface S3Settings {
  /** An S3-compatible server's address; AWS's endpoint for the region when absent. */
  readonly endpoint?: string;
  readonly region: string;
  /** The bucket in the path rather than the host name, as most S3-compatible servers need. */
  readonly forcePathStyle: boolean;
}

/** An access key, for a test server only: the app never names credentials. */
export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/**
 * The S3 store's client. Its credentials come from the SDK's default provider chain (the environment, a shared
 * profile, the instance's or container's role), so none is ever in the repository or the config, unless given here,
 * which only tests do for their own server.
 */
export function createS3Client(settings: S3Settings, credentials?: S3Credentials): S3Client {
  return new S3Client({
    region: settings.region,
    forcePathStyle: settings.forcePathStyle,
    ...(settings.endpoint === undefined ? {} : { endpoint: settings.endpoint }),
    ...(credentials === undefined ? {} : { credentials }),
  });
}
