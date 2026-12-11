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
