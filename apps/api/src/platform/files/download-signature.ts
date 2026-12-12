import { createHmac, timingSafeEqual } from 'node:crypto';
import type { MasterKey } from '../crypto/master-key';
import type { FileId, InstitutionId } from '../ids';

// The key's own HKDF label, so it signs download URLs and nothing else, and no other key signs them.
const DOWNLOAD_URL_INFO = 'visionsis/v1/file-download-url';
// HMAC-SHA256 is 32 bytes: 43 characters of base64url without padding.
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{43}$/;

/** What a local download URL grants: one school's one file, until a moment. */
export interface DownloadClaim {
  readonly institutionId: InstitutionId;
  readonly fileId: FileId;
  /** When the URL stops working, in whole seconds since the Unix epoch. */
  readonly expires: number;
}

/**
 * Signs and checks the local store's download URLs: HMAC-SHA256 over the school, the file and the expiry, under a key
 * derived from the master key with HKDF. A URL is a capability, so the signature binds all three: a URL for one file
 * cannot fetch another, a URL from one school's address cannot be used at another's, and a URL's expiry cannot be moved.
 */
export class DownloadSignature {
  // A private field: util.inspect and JSON.stringify do not show it.
  readonly #key: Buffer;

  private constructor(key: Buffer) {
    this.#key = key;
  }

  /** The signer whose key is derived from the master key. */
  static fromMasterKey(masterKey: MasterKey): DownloadSignature {
    return new DownloadSignature(masterKey.deriveKey(DOWNLOAD_URL_INFO));
  }

  /** The signature of the claim, in base64url. */
  sign(claim: DownloadClaim): string {
    return this.#mac(claim).toString('base64url');
  }

  /**
   * True when the signature is the claim's, compared in constant time. False for anything else, a malformed signature
   * or another spelling of the same bytes included.
   */
  verify(claim: DownloadClaim, signature: string): boolean {
    if (!SIGNATURE_TEXT.test(signature)) {
      return false;
    }
    const given = Buffer.from(signature, 'base64url');
    // The last character carries two unused bits: only the one spelling the signature was issued in is taken.
    if (given.toString('base64url') !== signature) {
      return false;
    }
    return timingSafeEqual(given, this.#mac(claim));
  }

  #mac(claim: DownloadClaim): Buffer {
    // Ids are UUIDs and the expiry is digits, so the newlines keep the three apart.
    return createHmac('sha256', this.#key)
      .update(`${claim.institutionId}\n${claim.fileId}\n${String(claim.expires)}`)
      .digest();
  }
}
