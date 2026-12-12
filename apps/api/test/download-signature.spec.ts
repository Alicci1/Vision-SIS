// The local store's download signature (Task 13, R7): HMAC-SHA256 over the school, the file and the expiry, under a key
// derived from the master key with HKDF and a label of its own. Recomputed here with node:crypto, so the label and the
// signed text are pinned; a signature for anything else, or under another key, never verifies.
import { createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DownloadSignature } from '../src/platform/files/download-signature';
import { parseFileId, parseInstitutionId } from '../src/platform/ids';
import { masterKeyFrom, randomMasterKey } from './helpers/master-key';

// Invented: 32 bytes of 0x01, in base64.
const MASTER_TEXT = Buffer.alloc(32, 1).toString('base64');
const SCHOOL = parseInstitutionId('11111111-1111-4111-8111-111111111111');
const OTHER_SCHOOL = parseInstitutionId('22222222-2222-4222-8222-222222222222');
const FILE = parseFileId('33333333-3333-4333-8333-333333333333');
const OTHER_FILE = parseFileId('44444444-4444-4444-8444-444444444444');
const EXPIRES = 1_796_000_000;

describe('DownloadSignature', () => {
  const signature = DownloadSignature.fromMasterKey(masterKeyFrom(MASTER_TEXT));
  const signed = signature.sign({ institutionId: SCHOOL, fileId: FILE, expires: EXPIRES });

  it('is HMAC-SHA256 under the HKDF key labelled visionsis/v1/file-download-url, in base64url', () => {
    const key = Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.alloc(32, 1),
        Buffer.alloc(0),
        'visionsis/v1/file-download-url',
        32,
      ),
    );
    const expected = createHmac('sha256', key)
      .update(`${SCHOOL}\n${FILE}\n${String(EXPIRES)}`)
      .digest('base64url');
    expect(signed).toBe(expected);
  });

  it('verifies what it signed', () => {
    expect(
      signature.verify({ institutionId: SCHOOL, fileId: FILE, expires: EXPIRES }, signed),
    ).toBe(true);
  });

  it.each([
    ['another school', { institutionId: OTHER_SCHOOL, fileId: FILE, expires: EXPIRES }],
    ['another file', { institutionId: SCHOOL, fileId: OTHER_FILE, expires: EXPIRES }],
    ['another expiry', { institutionId: SCHOOL, fileId: FILE, expires: EXPIRES + 1 }],
  ])('refuses the signature for %s', (_case, claim) => {
    expect(signature.verify(claim, signed)).toBe(false);
  });

  it('refuses a signature made under another master key', () => {
    const other = DownloadSignature.fromMasterKey(randomMasterKey());
    const claim = { institutionId: SCHOOL, fileId: FILE, expires: EXPIRES };
    expect(signature.verify(claim, other.sign(claim))).toBe(false);
  });

  it.each(['', 'abc', `${signed}A`, signed.slice(1), `${signed.slice(0, -1)}+`, '%00'])(
    'refuses the malformed signature %j',
    (malformed) => {
      expect(
        signature.verify({ institutionId: SCHOOL, fileId: FILE, expires: EXPIRES }, malformed),
      ).toBe(false);
    },
  );
});
