import { resolve } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { Module, type DynamicModule, type Provider, type Type } from '@nestjs/common';
import type { AppConfig } from '../../config/config';
import { AuthModule } from '../auth/auth.module';
import { DownloadSignature } from './download-signature';
import { FileContentController } from './file-content.controller';
import { FileStore } from './file-store';
import { FilesController } from './files.controller';
import { LocalFileStore } from './local-file-store';
import { ObjectStore } from './object-store';
import { createS3Client } from './s3-client';
import { S3FileStore } from './s3-file-store';

/** The settings the file store is built from. */
export type FileStoreConfig = Pick<
  AppConfig,
  | 'FILE_STORE'
  | 'FILE_STORE_DIR'
  | 'S3_ENDPOINT'
  | 'S3_BUCKET'
  | 'S3_REGION'
  | 'S3_FORCE_PATH_STYLE'
  | 'VISIONSIS_MASTER_KEY'
>;

interface StoreParts {
  readonly providers: Provider[];
  readonly controllers: Type<unknown>[];
}

function localStore(config: FileStoreConfig): StoreParts {
  const directory = resolve(config.FILE_STORE_DIR);
  const signature = DownloadSignature.fromMasterKey(config.VISIONSIS_MASTER_KEY);
  return {
    providers: [
      {
        provide: LocalFileStore,
        useFactory: (): LocalFileStore => new LocalFileStore(directory, signature),
      },
      { provide: ObjectStore, useExisting: LocalFileStore },
    ],
    // Downloads are served by the API itself.
    controllers: [FilesController, FileContentController],
  };
}

function s3Store(config: FileStoreConfig): StoreParts {
  const { S3_BUCKET: bucket, S3_REGION: region } = config;
  if (bucket === undefined || region === undefined) {
    // loadConfig refuses this already.
    throw new Error('The S3 file store needs S3_BUCKET and S3_REGION');
  }
  return {
    providers: [
      {
        provide: S3Client,
        useFactory: (): S3Client =>
          createS3Client({
            region,
            forcePathStyle: config.S3_FORCE_PATH_STYLE,
            ...(config.S3_ENDPOINT === undefined ? {} : { endpoint: config.S3_ENDPOINT }),
          }),
      },
      {
        provide: ObjectStore,
        useFactory: (client: S3Client): ObjectStore => new S3FileStore(client, bucket),
        inject: [S3Client],
      },
    ],
    // Downloads are presigned URLs of the bucket.
    controllers: [FilesController],
  };
}

/** Files: FileStore over the store FILE_STORE names, and the file routes under /files. */
@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a NestJS module is a class that only builds its dynamic module
export class FilesModule {
  static forRoot(config: FileStoreConfig): DynamicModule {
    const store = config.FILE_STORE === 'local' ? localStore(config) : s3Store(config);
    return {
      module: FilesModule,
      imports: [AuthModule],
      controllers: store.controllers,
      providers: [FileStore, ...store.providers],
      exports: [FileStore],
    };
  }
}
