// Review focus 1: a request whose host matches no active institution gets 404 and never falls back
// to a default institution. Requests set only the Host header (CLAUDE.md).
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import type { Database } from '../src/platform/db/types';
import { bodyOf, startTestApp, testConfig, type TestApp } from './helpers/app';
import { failOnPoolError, startTestDb, type TestDb } from './helpers/db';
import { jsonOf, sendRaw } from './helpers/raw-http';
import { seedInstitution, setInstitutionStatus } from './helpers/tenancy';

const BRANDING = '/api/v1/branding';
const CCI_LOGO = 'https://cci.example.edu/logo.svg';
const CCI_COLOUR = '#0c6b68';
const CUSTOM_DOMAIN = 'sis.example.edu';
// A custom domain written under the base domain. Addresses there belong to slugs alone, so it never resolves.
const SHADOW_DOMAIN = 'maple.test.local';
// Another school's custom domain set to CCI's own address: it must never take CCI's requests.
const CCI_ADDRESS = 'cci.test.local';
// One body for every miss, so a response never tells which institutions exist.
const NOT_FOUND = { error: 'not_found', message: 'Not Found' };

const CCI_BRANDING = { name: 'CCI', logoUrl: CCI_LOGO, primaryColor: CCI_COLOUR, locale: 'en-US' };

describe('resolving the institution for a request', () => {
  let testDb: TestDb;
  let database: Database;
  let systemDb: SystemDb;
  let app: TestApp;
  let api: ReturnType<typeof request>;

  async function suspend(slug: string): Promise<void> {
    await setInstitutionStatus(systemDb, slug, 'suspended');
  }

  beforeAll(async () => {
    testDb = await startTestDb();
    database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    systemDb = new SystemDb(database);
    await seedInstitution(systemDb, {
      slug: 'cci',
      name: 'CCI',
      branding: { logoUrl: CCI_LOGO, primaryColor: CCI_COLOUR },
    });
    await seedInstitution(systemDb, { slug: 'oak', name: 'Oak Academy' });
    await seedInstitution(systemDb, {
      slug: 'harbor',
      name: 'Harbor College',
      custom_domain: CUSTOM_DOMAIN,
    });
    await seedInstitution(systemDb, {
      slug: 'broken',
      name: 'Broken Branding School',
      branding: { logoUrl: 'javascript:alert(1)', primaryColor: 'teal' },
    });
    await seedInstitution(systemDb, { slug: 'elm', custom_domain: SHADOW_DOMAIN });
    await seedInstitution(systemDb, {
      slug: 'pine',
      name: 'Pine School',
      custom_domain: CCI_ADDRESS,
    });
    app = await startTestApp({ config: testConfig(testDb) });
    api = request(app.server);
  });

  afterAll(async () => {
    try {
      await app.close();
      await database.destroy();
    } finally {
      await testDb.stop();
    }
  });

  it('resolves by subdomain', async () => {
    await api
      .get(BRANDING)
      .set('Host', 'cci.test.local')
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(CCI_BRANDING);
      });
  });

  it('resolves a custom domain', async () => {
    await api
      .get(BRANDING)
      .set('Host', CUSTOM_DOMAIN)
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toMatchObject({ name: 'Harbor College' });
      });
  });

  it.each([
    'nope.test.local',
    'test.local',
    'cci.test.local.evil.com',
    'a.cci.test.local',
    'cci.test.local.',
    'cci.test.local:notaport',
    'xcci.test.local',
    'cci.test.localx',
    SHADOW_DOMAIN,
    '',
  ])('returns 404 for host %j', async (h) => {
    await api
      .get(BRANDING)
      .set('Host', h)
      .expect(404)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(NOT_FOUND);
      });
  });

  it.each([
    ['cci.test.local', 'nope.test.local'],
    ['cci.test.local', 'oak.test.local'],
    ['nope.test.local', 'cci.test.local'],
  ])('returns 404 for two Host headers, %s then %s', async (first, second) => {
    // supertest cannot send a header twice, so the request is written to a socket as it is.
    const response = await sendRaw(app.server, [
      `GET ${BRANDING} HTTP/1.1`,
      `Host: ${first}`,
      `Host: ${second}`,
    ]);
    expect(response.status).toBe(404);
    expect(jsonOf(response)).toEqual(NOT_FOUND);
  });

  it('returns 404 for a request with no Host header', async () => {
    const response = await sendRaw(app.server, [`GET ${BRANDING} HTTP/1.1`]);
    expect(response.status).toBe(404);
    expect(jsonOf(response)).toEqual(NOT_FOUND);
  });

  it("never gives a school's subdomain to another school whose custom domain names it", async () => {
    await api
      .get(BRANDING)
      .set('Host', CCI_ADDRESS)
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(CCI_BRANDING);
      });
  });

  it('does not name the framework in its responses', async () => {
    for (const host of ['cci.test.local', 'nope.test.local']) {
      const response = await api.get(BRANDING).set('Host', host);
      expect(response.get('X-Powered-By')).toBeUndefined();
    }
  });

  it('resolves an uppercase host', async () => {
    await api
      .get(BRANDING)
      .set('Host', 'CCI.TEST.LOCAL')
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(CCI_BRANDING);
      });
  });

  it('resolves a host with a port', async () => {
    await api
      .get(BRANDING)
      .set('Host', 'cci.test.local:5173')
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(CCI_BRANDING);
      });
  });

  it.each([
    ['X-Forwarded-Host', 'cci.test.local'],
    ['Forwarded', 'host=cci.test.local'],
    ['X-Original-Host', 'cci.test.local'],
  ])('ignores %s and reads only the Host header', async (header, value) => {
    await api.get(BRANDING).set('Host', 'nope.test.local').set(header, value).expect(404);
    await api
      .get(BRANDING)
      .set('Host', 'oak.test.local')
      .set(header, value)
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toMatchObject({ name: 'Oak Academy' });
      });
  });

  it('returns null logo and colour when none is set', async () => {
    await api
      .get(BRANDING)
      .set('Host', 'oak.test.local')
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({
          name: 'Oak Academy',
          logoUrl: null,
          primaryColor: null,
          locale: 'en-US',
        });
      });
  });

  it('returns nulls rather than an error when the stored branding is invalid', async () => {
    await api
      .get(BRANDING)
      .set('Host', 'broken.test.local')
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({
          name: 'Broken Branding School',
          logoUrl: null,
          primaryColor: null,
          locale: 'en-US',
        });
      });
  });

  it('checks the host before routing, so an unknown host and an unknown path look the same', async () => {
    for (const path of ['/api/v1/no-such-route', '/', '/no-prefix']) {
      await api
        .get(path)
        .set('Host', 'nope.test.local')
        .expect(404)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(NOT_FOUND);
        });
      await api
        .get(path)
        .set('Host', 'cci.test.local')
        .expect(404)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(NOT_FOUND);
        });
    }
  });

  it('returns 404 for a suspended institution', async () => {
    await suspend('cci');
    try {
      await api
        .get(BRANDING)
        .set('Host', 'cci.test.local')
        .expect(404)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(NOT_FOUND);
        });
      // The other institutions are not affected.
      await api.get(BRANDING).set('Host', 'oak.test.local').expect(200);
    } finally {
      await setInstitutionStatus(systemDb, 'cci', 'active');
    }
  });

  it('returns 404 for a suspended institution reached by its custom domain', async () => {
    await suspend('harbor');
    try {
      await api.get(BRANDING).set('Host', CUSTOM_DOMAIN).expect(404);
    } finally {
      await setInstitutionStatus(systemDb, 'harbor', 'active');
    }
  });

  it.each([
    'SIS.Example.org',
    'sis.example.org.',
    'sis.example.org:443',
    'localhost',
    '10.0.0.1',
    '-sis.example.org',
    'sis_school.example.org',
    `${'a'.repeat(64)}.example.org`,
    '',
  ])('stores no custom domain %j, which is not a lowercase hostname', async (customDomain) => {
    await expect(seedInstitution(systemDb, { custom_domain: customDomain })).rejects.toThrow(
      /institution_custom_domain_format/,
    );
  });

  it('gives a custom domain to one institution only', async () => {
    await expect(seedInstitution(systemDb, { custom_domain: CUSTOM_DOMAIN })).rejects.toThrow(
      /unique/,
    );
  });
});
