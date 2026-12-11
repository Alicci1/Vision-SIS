// Every error response has the shape { error, message, fields? }. Unexpected errors, database errors
// included, return a generic 500 with no detail; the detail is logged, the request body never is.
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { IsString } from 'class-validator';
import request, { type Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/platform/db/pool';
import { SystemDb } from '../src/platform/db/system-db';
import { bodyOf, startTestApp, testConfig, type TestApp } from './helpers/app';
import { failOnPoolError, startTestDb, type TestDb } from './helpers/db';
import { seedInstitution } from './helpers/tenancy';

const HOST = 'cci.test.local';
const ECHO_PATH = '/api/v1/probe/echo';
const FAIL_PATH = '/api/v1/probe/fail';
const INTERNAL_ERROR = { error: 'internal_error', message: 'Internal Server Error' };
const UNSUPPORTED_MEDIA_TYPE = {
  error: 'unsupported_media_type',
  message: 'Unsupported Media Type',
};
const FAILURE_DETAIL = 'probe failure detail';
// Invented, and stands for personal data a request body may carry.
const BODY_MARKER = 'Invented Person 000-00-0000';

/** A request class written the way every route's request class is: validated, constructor-initialised. */
class ProbeRequest {
  @IsString()
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

@Controller('probe')
class ProbeController {
  @Post('echo')
  @HttpCode(200)
  echo(@Body() body: ProbeRequest): ProbeRequest {
    return new ProbeRequest(body.name);
  }

  @Post('fail')
  fail(@Body() body: ProbeRequest): ProbeRequest {
    throw new Error(`${FAILURE_DETAIL} (${String(body.name.length)} characters)`);
  }
}

describe('error responses', () => {
  let testDb: TestDb;
  let app: TestApp;
  let api: ReturnType<typeof request>;

  beforeAll(async () => {
    testDb = await startTestDb();
    const database = createDatabase({ url: testDb.url, onPoolError: failOnPoolError });
    try {
      await seedInstitution(new SystemDb(database), { slug: 'cci', name: 'CCI' });
    } finally {
      await database.destroy();
    }
    app = await startTestApp({ config: testConfig(testDb), controllers: [ProbeController] });
    api = request(app.server);
  });

  afterAll(async () => {
    try {
      await app.close();
    } finally {
      await testDb.stop();
    }
  });

  it('checks the host before validation or the handler run, on routes of every module', async () => {
    const logged = app.logger.entries.length;
    await api
      .post('/api/v1/probe/fail')
      .set('Host', 'nope.test.local')
      .send({ name: 'Ada', role: 'admin' })
      .expect(404)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({ error: 'not_found', message: 'Not Found' });
      });
    // The handler would have thrown, and that would have been logged.
    expect(app.logger.entries.slice(logged)).toEqual([]);
  });

  it('accepts a valid request body', async () => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .send({ name: 'Ada' })
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({ name: 'Ada' });
      });
  });

  it('rejects an unknown request property, naming it', async () => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .send({ name: 'Ada', role: 'admin' })
      .expect(400)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({
          error: 'validation_failed',
          message: 'The request is not valid.',
          fields: { role: 'property role should not exist' },
        });
      });
  });

  it('rejects an invalid request property, naming it', async () => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .send({ name: 42 })
      .expect(400)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({
          error: 'validation_failed',
          message: 'The request is not valid.',
          fields: { name: 'name must be a string' },
        });
      });
  });

  it('accepts a JSON body that names its character set', async () => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .set('Content-Type', 'application/json; charset=utf-8')
      .send(JSON.stringify({ name: 'Ada' }))
      .expect(200)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({ name: 'Ada' });
      });
  });

  // A form on another site can post these without a preflight, so only JSON bodies are read.
  it.each([
    ['application/x-www-form-urlencoded', 'name=Ada'],
    ['text/plain', '{"name":"Ada"}'],
    [
      'multipart/form-data; boundary=x',
      '--x\r\nContent-Disposition: form-data; name="name"\r\n\r\nAda\r\n--x--',
    ],
  ])('refuses a %s body with 415', async (contentType, body) => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .set('Content-Type', contentType)
      .send(body)
      .expect(415)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(UNSUPPORTED_MEDIA_TYPE);
      });
  });

  it('answers a malformed JSON body with the error shape', async () => {
    await api
      .post('/api/v1/probe/echo')
      .set('Host', HOST)
      .set('Content-Type', 'application/json')
      .send('{"name":')
      .expect(400)
      .expect((r) => {
        expect(bodyOf(r)).toEqual({ error: 'bad_request', message: 'Bad Request' });
      });
  });

  it('returns a generic 500 for an unexpected error and logs the detail, never the body', async () => {
    await api
      .post('/api/v1/probe/fail')
      .set('Host', HOST)
      .send({ name: BODY_MARKER })
      .expect(500)
      .expect((r) => {
        expect(bodyOf(r)).toEqual(INTERNAL_ERROR);
        expect(r.text).not.toContain(FAILURE_DETAIL);
      });
    expect(app.logger.textAt('error')).toContain(FAILURE_DETAIL);
    expect(app.logger.textAt('error')).toContain('POST /api/v1/probe/fail');
    expect(app.logger.allText()).not.toContain(BODY_MARKER);
  });

  // Responses carry personal data, so no browser or proxy may keep a copy, of an error either.
  it.each<[string, number, () => Test]>([
    ['a success', 200, () => api.post(ECHO_PATH).set('Host', HOST).send({ name: 'Ada' })],
    ['a validation error', 400, () => api.post(ECHO_PATH).set('Host', HOST).send({ name: 42 })],
    [
      'a malformed body',
      400,
      () =>
        api
          .post(ECHO_PATH)
          .set('Host', HOST)
          .set('Content-Type', 'application/json')
          .send('{"name":'),
    ],
    [
      'a body that is not JSON',
      415,
      () => api.post(ECHO_PATH).set('Host', HOST).set('Content-Type', 'text/plain').send('Ada'),
    ],
    ['an unknown host', 404, () => api.get('/api/v1/branding').set('Host', 'nope.test.local')],
    ['an unknown route', 404, () => api.get('/api/v1/nothing-here').set('Host', HOST)],
    ['a path outside the API', 404, () => api.get('/elsewhere').set('Host', HOST)],
    ['an unexpected error', 500, () => api.post(FAIL_PATH).set('Host', HOST).send({ name: 'Ada' })],
  ])('tells clients never to store %s', async (_case, status, send) => {
    await send().expect(status).expect('Cache-Control', 'no-store');
  });

  it('returns the same generic 500 when the database refuses the connection', async () => {
    const url = new URL(testDb.url);
    url.password = 'not-the-password';
    const broken = await startTestApp({ config: testConfig({ ...testDb, url: url.toString() }) });
    try {
      await request(broken.server)
        .get('/api/v1/branding')
        .set('Host', HOST)
        .expect(500)
        .expect((r) => {
          expect(bodyOf(r)).toEqual(INTERNAL_ERROR);
          expect(r.text).not.toMatch(/password|visionsis_app/);
        });
      expect(broken.logger.textAt('error')).toMatch(/password authentication failed/);
    } finally {
      await broken.close();
    }
  });
});
