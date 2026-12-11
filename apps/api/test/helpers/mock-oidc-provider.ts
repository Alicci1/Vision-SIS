// A local OpenID Connect provider for the single sign-on tests, written from OpenID Connect Core 1.0 (authorization code
// flow, ID token) and OpenID Connect Discovery 1.0, with RFC 7636 (PKCE, S256) and RFC 7515/7518 (ES256 signatures).
// It is not Microsoft Entra ID or Google: the connector is not verified against either live vendor.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { base64Url, MockSigningKeys, SIGNING_ALGORITHM, type MockLogin } from './mock-oidc-tokens';

export type { MockLogin, MockSigningKey } from './mock-oidc-tokens';

const LOCALHOST = '127.0.0.1';
const TOKEN_LIFETIME_SECONDS = 300;
const RANDOM_BYTES = 32;
const FORM_MEDIA_TYPE = 'application/x-www-form-urlencoded';

/** A client registered at the provider, with the one redirect URI it accepts. */
export interface MockClient {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

/** The time the provider issues its tokens at: the test's clock, which the API reads too. */
export interface MockClock {
  now(): Date;
}

export interface MockProviderOptions {
  /** The issuer its discovery document names, from its real one. Its real one when absent. */
  readonly advertisedIssuer?: (issuer: string) => string;
}

interface IssuedCode {
  readonly client: MockClient;
  readonly codeChallenge: string;
  readonly nonce: string;
  readonly login: MockLogin;
  used: boolean;
}

const tokenRequestSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string(),
  redirect_uri: z.string(),
  code_verifier: z.string(),
  client_id: z.string(),
  client_secret: z.string(),
});

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, to: URL): void {
  res.writeHead(302, { Location: to.href });
  res.end();
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

/** An issuer URL on a local port nothing listens on: a server is started there and stopped again. */
export async function unreachableIssuer(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const address = server.address();
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP port');
  }
  return `http://${LOCALHOST}:${String(address.port)}`;
}

/** A provider on a free local port, over plain HTTP. Tests choose who signs in with setLogin. */
export class MockOidcProvider {
  /** Every request received, as "METHOD /path", in order. */
  readonly requests: string[] = [];
  /** Every code, access token and ID token issued, to check that none reaches the API's logs. */
  readonly issued: string[] = [];
  /** The redirect_uri of every token request, in order. */
  readonly tokenRedirectUris: string[] = [];
  private login: MockLogin = { subject: 'nobody' };
  private readonly codes = new Map<string, IssuedCode>();
  private readonly keys = new MockSigningKeys();

  private constructor(
    private readonly server: Server,
    readonly issuer: string,
    private readonly clients: readonly MockClient[],
    private readonly clock: MockClock,
    private readonly options: MockProviderOptions,
  ) {}

  /** Starts a provider that knows the given clients and issues its tokens at the clock's time. */
  static async start(
    clients: readonly MockClient[],
    clock: MockClock,
    options: MockProviderOptions = {},
  ): Promise<MockOidcProvider> {
    let provider: MockOidcProvider | null = null;
    const server = createServer((req, res) => {
      if (provider === null) {
        res.writeHead(503).end();
        return;
      }
      provider.handle(req, res).catch(() => {
        res.writeHead(500).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      server.close();
      throw new Error('Expected the mock provider to listen on a TCP port');
    }
    const issuer = `http://${LOCALHOST}:${String(address.port)}`;
    provider = new MockOidcProvider(server, issuer, clients, clock, options);
    return provider;
  }

  /** Who the next authorizations sign in, and how their ID tokens are made. */
  setLogin(login: MockLogin): void {
    this.login = login;
  }

  /** How many requests reached a path, such as /token. */
  count(path: string): number {
    return this.requests.filter((request) => request.endsWith(` ${path}`)).length;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error === undefined) {
          resolve();
        } else {
          reject(error);
        }
      });
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.issuer);
    const route = `${req.method ?? ''} ${url.pathname}`;
    this.requests.push(route);
    switch (route) {
      case 'GET /.well-known/openid-configuration':
        sendJson(res, 200, this.discovery());
        return;
      case 'GET /jwks':
        sendJson(res, 200, this.keys.jwks);
        return;
      case 'GET /authorize':
        this.authorize(url.searchParams, res);
        return;
      case 'POST /token':
        await this.token(req, res);
        return;
      default:
        res.writeHead(404).end();
    }
  }

  /** OpenID Connect Discovery 1.0, section 3. */
  private discovery(): Record<string, unknown> {
    return {
      issuer: this.options.advertisedIssuer?.(this.issuer) ?? this.issuer,
      authorization_endpoint: `${this.issuer}/authorize`,
      token_endpoint: `${this.issuer}/token`,
      jwks_uri: `${this.issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: [SIGNING_ALGORITHM],
      scopes_supported: ['openid', 'email'],
      token_endpoint_auth_methods_supported: ['client_secret_post'],
      claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'email', 'email_verified'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code'],
    };
  }

  /** OpenID Connect Core 1.0, section 3.1.2: checks the request, then answers the client's redirect URI. */
  private authorize(params: URLSearchParams, res: ServerResponse): void {
    const client = this.clients.find((c) => c.clientId === params.get('client_id'));
    const state = params.get('state');
    const nonce = params.get('nonce');
    const codeChallenge = params.get('code_challenge');
    if (client === undefined) {
      res.writeHead(400).end();
      return;
    }
    const valid =
      params.get('redirect_uri') === client.redirectUri &&
      params.get('response_type') === 'code' &&
      (params.get('scope') ?? '').split(' ').includes('openid') &&
      params.get('code_challenge_method') === 'S256' &&
      state !== null &&
      nonce !== null &&
      codeChallenge !== null;
    if (!valid) {
      // An unchecked redirect URI is never followed (RFC 6749 section 4.1.2.1).
      res.writeHead(400).end();
      return;
    }
    const to = new URL(client.redirectUri);
    if (this.login.error !== undefined) {
      to.searchParams.set('error', this.login.error);
    } else {
      const code = base64Url(randomBytes(RANDOM_BYTES));
      this.issued.push(code);
      this.codes.set(code, { client, codeChallenge, nonce, login: this.login, used: false });
      to.searchParams.set('code', code);
    }
    to.searchParams.set('state', state);
    redirect(res, to);
  }

  /** OpenID Connect Core 1.0, section 3.1.3, with client_secret_post and the PKCE verifier (RFC 7636 section 4.6). */
  private async token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const mediaType = (req.headers['content-type'] ?? '').split(';')[0]?.trim();
    const body = await readBody(req);
    const parsed = tokenRequestSchema.safeParse(
      Object.fromEntries(new URLSearchParams(mediaType === FORM_MEDIA_TYPE ? body : '')),
    );
    if (!parsed.success) {
      sendJson(res, 400, { error: 'invalid_request' });
      return;
    }
    const request = parsed.data;
    this.tokenRedirectUris.push(request.redirect_uri);
    const issued = this.codes.get(request.code);
    if (issued === undefined) {
      sendJson(res, 400, { error: 'invalid_grant' });
      return;
    }
    const { client } = issued;
    if (client.clientId !== request.client_id || client.clientSecret !== request.client_secret) {
      sendJson(res, 401, { error: 'invalid_client' });
      return;
    }
    const challenge = base64Url(createHash('sha256').update(request.code_verifier).digest());
    if (
      issued.used ||
      request.redirect_uri !== client.redirectUri ||
      challenge !== issued.codeChallenge
    ) {
      sendJson(res, 400, { error: 'invalid_grant' });
      return;
    }
    issued.used = true;
    const accessToken = base64Url(randomBytes(RANDOM_BYTES));
    const idToken = this.keys.idToken(issued.login, {
      issuer: this.issuer,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      nonce: issued.nonce,
      now: this.clock.now(),
    });
    this.issued.push(accessToken, idToken);
    sendJson(res, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: TOKEN_LIFETIME_SECONDS,
      id_token: idToken,
    });
  }
}
