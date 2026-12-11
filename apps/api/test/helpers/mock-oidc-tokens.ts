// The mock OpenID provider's ID tokens (OpenID Connect Core 1.0, section 2): their claims, as each test asks for them,
// and their signatures. ES256 with the key its JWK Set publishes (RFC 7517, RFC 7518 section 3.4), or, to be refused,
// another key, no signature (alg none) or HS256 keyed with the client secret.
import { createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

export const SIGNING_ALGORITHM = 'ES256';
const PUBLISHED_KEY_ID = 'mock-key-1';
const UNPUBLISHED_KEY_ID = 'mock-key-unpublished';
const OTHER_AUDIENCE = 'some-other-client';
const TOKEN_LIFETIME_SECONDS = 300;
const RANDOM_BYTES = 32;
const MS_PER_SECOND = 1000;

/**
 * Which key signs the ID token: the one the JWKS publishes, another under its own key id, another under the same id,
 * none at all (alg none), or the client secret (HS256).
 */
export type MockSigningKey = 'published' | 'unpublished' | 'impostor' | 'none' | 'client-secret';

/** Who the provider signs in at its next authorization, and how it then makes the ID token. */
export interface MockLogin {
  readonly subject: string;
  /** Left out of the ID token when absent. */
  readonly email?: string;
  /** Left out of the ID token when absent. A string tests a provider that sends the wrong type. */
  readonly emailVerified?: boolean | string;
  /** The nonce the ID token carries: the one asked for (default), another, or none. */
  readonly nonce?: 'echo' | 'wrong' | 'absent';
  /** The ID token's audience: the client (default) or another one. */
  readonly audience?: 'client' | 'other';
  /** The ID token's azp (authorized party), left out when absent: the client or another one. */
  readonly authorizedParty?: 'client' | 'other';
  /** The ID token's iss: the provider's issuer (default) or another one. */
  readonly issuer?: 'provider' | 'other';
  /** Seconds from the provider's now to the ID token's iat. 0 when absent. */
  readonly issuedAt?: number;
  /** Seconds from the provider's now to the ID token's exp. 300 when absent; negative for an expired token. */
  readonly expiresAt?: number;
  readonly signingKey?: MockSigningKey;
  /** The authorization answers with this error instead of a code, for example access_denied. */
  readonly error?: string;
}

/** What the provider knows when it makes an ID token: itself, the client, the nonce asked for, and the time. */
export interface IdTokenContext {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly nonce: string;
  readonly now: Date;
}

export function base64Url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function newKeyPair(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' });
}

function randomValue(): string {
  return base64Url(randomBytes(RANDOM_BYTES));
}

/** The ID token's claims, as the login asks for them. */
function idTokenClaims(login: MockLogin, context: IdTokenContext): Record<string, unknown> {
  const now = Math.floor(context.now.getTime() / MS_PER_SECOND);
  const nonce = login.nonce ?? 'echo';
  return {
    iss: login.issuer === 'other' ? `${context.issuer}/other` : context.issuer,
    sub: login.subject,
    aud: login.audience === 'other' ? OTHER_AUDIENCE : context.clientId,
    exp: now + (login.expiresAt ?? TOKEN_LIFETIME_SECONDS),
    iat: now + (login.issuedAt ?? 0),
    ...(nonce === 'absent' ? {} : { nonce: nonce === 'wrong' ? randomValue() : context.nonce }),
    ...(login.authorizedParty === undefined
      ? {}
      : { azp: login.authorizedParty === 'other' ? OTHER_AUDIENCE : context.clientId }),
    ...(login.email === undefined ? {} : { email: login.email }),
    ...(login.emailVerified === undefined ? {} : { email_verified: login.emailVerified }),
  };
}

/** A new pair of P-256 keys for one provider, and the ID tokens it signs with them. */
export class MockSigningKeys {
  /** The JWK Set the provider publishes: the published key only. */
  readonly jwks: { readonly keys: readonly Record<string, unknown>[] };
  private readonly published: KeyObject;
  private readonly other: KeyObject;

  constructor() {
    const keys = newKeyPair();
    this.published = keys.privateKey;
    this.jwks = {
      keys: [
        {
          ...keys.publicKey.export({ format: 'jwk' }),
          kid: PUBLISHED_KEY_ID,
          alg: SIGNING_ALGORITHM,
          use: 'sig',
        },
      ],
    };
    this.other = newKeyPair().privateKey;
  }

  /** The login's ID token as a compact JWS, signed as the login asks. */
  idToken(login: MockLogin, context: IdTokenContext): string {
    const claims = base64Url(JSON.stringify(idTokenClaims(login, context)));
    const choice = login.signingKey ?? 'published';
    switch (choice) {
      case 'none':
        return `${base64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${claims}.`;
      case 'client-secret': {
        const input = `${base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${claims}`;
        const mac = createHmac('sha256', context.clientSecret).update(input).digest();
        return `${input}.${base64Url(mac)}`;
      }
      case 'published':
        return this.es256(claims, PUBLISHED_KEY_ID, this.published);
      case 'unpublished':
        return this.es256(claims, UNPUBLISHED_KEY_ID, this.other);
      case 'impostor':
        return this.es256(claims, PUBLISHED_KEY_ID, this.other);
    }
  }

  private es256(claims: string, keyId: string, privateKey: KeyObject): string {
    const header = { alg: SIGNING_ALGORITHM, typ: 'JWT', kid: keyId };
    const input = `${base64Url(JSON.stringify(header))}.${claims}`;
    // JWS ES256 is the raw r and s, 32 bytes each (RFC 7518 section 3.4), not DER.
    const signature = sign('sha256', Buffer.from(input), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    return `${input}.${base64Url(signature)}`;
  }
}
