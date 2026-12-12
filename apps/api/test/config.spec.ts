import { describe, expect, it } from 'vitest';
import { loadConfig, type EnvSource } from '../src/config/config';
import { randomMasterKeyText } from './helpers/master-key';

const REQUIRED: EnvSource = {
  DATABASE_URL: 'postgres://app@localhost/visionsis',
  DATABASE_URL_MIGRATOR: 'postgres://migrator@localhost/visionsis',
  VISIONSIS_MASTER_KEY: randomMasterKeyText(),
};

describe('loadConfig', () => {
  it('defaults the base domain and the port', () => {
    expect(loadConfig(REQUIRED)).toMatchObject({ BASE_DOMAIN: 'test.local', PORT: 3000 });
  });

  it('lowercases the base domain', () => {
    expect(loadConfig({ ...REQUIRED, BASE_DOMAIN: 'VisionSIS.Example.com' }).BASE_DOMAIN).toBe(
      'visionsis.example.com',
    );
  });

  it.each([
    'test.local.',
    '.test.local',
    'https://test.local',
    'test.local:8080',
    'test local',
    '',
  ])('refuses the base domain %j', (BASE_DOMAIN) => {
    expect(() => loadConfig({ ...REQUIRED, BASE_DOMAIN })).toThrow(/BASE_DOMAIN/);
  });

  it('reads the port', () => {
    expect(loadConfig({ ...REQUIRED, PORT: '8080' }).PORT).toBe(8080);
  });

  it('treats an empty port as not set', () => {
    expect(loadConfig({ ...REQUIRED, PORT: '' }).PORT).toBe(3000);
  });

  it.each(['0', '65536', 'abc', '80.5'])('refuses the port %j', (PORT) => {
    expect(() => loadConfig({ ...REQUIRED, PORT })).toThrow(/PORT/);
  });
});

describe('file store settings', () => {
  const S3: EnvSource = {
    ...REQUIRED,
    FILE_STORE: 's3',
    S3_BUCKET: 'files',
    S3_REGION: 'us-west-2',
  };

  it('keeps files in a local directory under .data by default, which git ignores', () => {
    expect(loadConfig(REQUIRED)).toMatchObject({
      FILE_STORE: 'local',
      FILE_STORE_DIR: '.data/files',
      S3_FORCE_PATH_STYLE: false,
    });
    expect(loadConfig({ ...REQUIRED, FILE_STORE_DIR: '' }).FILE_STORE_DIR).toBe('.data/files');
    expect(loadConfig({ ...REQUIRED, FILE_STORE_DIR: '/srv/files' }).FILE_STORE_DIR).toBe(
      '/srv/files',
    );
  });

  it('reads the S3 settings, the endpoint optional', () => {
    expect(loadConfig(S3)).toMatchObject({
      FILE_STORE: 's3',
      S3_BUCKET: 'files',
      S3_REGION: 'us-west-2',
    });
    expect(loadConfig(S3).S3_ENDPOINT).toBeUndefined();
    expect(loadConfig({ ...S3, S3_ENDPOINT: 'http://127.0.0.1:8333' }).S3_ENDPOINT).toBe(
      'http://127.0.0.1:8333',
    );
    expect(loadConfig({ ...S3, S3_FORCE_PATH_STYLE: 'true' }).S3_FORCE_PATH_STYLE).toBe(true);
  });

  it.each(['S3_BUCKET', 'S3_REGION'])('needs %s for the S3 store', (name) => {
    expect(() => loadConfig({ ...S3, [name]: '' })).toThrow(new RegExp(name));
  });

  it.each(['yes', 'TRUE'])('refuses S3_FORCE_PATH_STYLE %j', (value) => {
    expect(() => loadConfig({ ...S3, S3_FORCE_PATH_STYLE: value })).toThrow(/S3_FORCE_PATH_STYLE/);
  });
});

describe('OIDC_ALLOW_INSECURE_ISSUER', () => {
  it('is off unless set', () => {
    expect(loadConfig(REQUIRED).OIDC_ALLOW_INSECURE_ISSUER).toBe(false);
    expect(
      loadConfig({ ...REQUIRED, NODE_ENV: 'test', OIDC_ALLOW_INSECURE_ISSUER: '' })
        .OIDC_ALLOW_INSECURE_ISSUER,
    ).toBe(false);
    expect(
      loadConfig({ ...REQUIRED, NODE_ENV: 'production', OIDC_ALLOW_INSECURE_ISSUER: 'false' })
        .OIDC_ALLOW_INSECURE_ISSUER,
    ).toBe(false);
  });

  it.each(['test', 'development'])('may be turned on when NODE_ENV is %s', (NODE_ENV) => {
    expect(
      loadConfig({ ...REQUIRED, NODE_ENV, OIDC_ALLOW_INSECURE_ISSUER: 'true' })
        .OIDC_ALLOW_INSECURE_ISSUER,
    ).toBe(true);
  });

  it('is refused when NODE_ENV is production', () => {
    expect(() =>
      loadConfig({ ...REQUIRED, NODE_ENV: 'production', OIDC_ALLOW_INSECURE_ISSUER: 'true' }),
    ).toThrow(/OIDC_ALLOW_INSECURE_ISSUER/);
  });

  it.each([undefined, '', 'staging', 'Production'])(
    'is refused when NODE_ENV is %j, which is neither test nor development',
    (NODE_ENV) => {
      expect(() =>
        loadConfig({ ...REQUIRED, NODE_ENV, OIDC_ALLOW_INSECURE_ISSUER: 'true' }),
      ).toThrow(/OIDC_ALLOW_INSECURE_ISSUER/);
    },
  );

  it.each(['yes', '1', 'TRUE', 'on'])('refuses the value %j', (value) => {
    expect(() =>
      loadConfig({ ...REQUIRED, NODE_ENV: 'test', OIDC_ALLOW_INSECURE_ISSUER: value }),
    ).toThrow(/OIDC_ALLOW_INSECURE_ISSUER/);
  });
});
