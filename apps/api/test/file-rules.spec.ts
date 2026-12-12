// The rules for what a file's metadata may be (Task 13, R6 and R7): a name is NFC, 1 to 255 characters, with no
// control or format characters (the rule custom-field text uses), and slashes, dots and any script are kept as given; a
// content type is a lowercase type/subtype with no parameters; the name header is percent-encoded UTF-8; a download
// names the file as an attachment in RFC 8187 form; a URL lives 1 to 3600 whole seconds.
import { describe, expect, it } from 'vitest';
import {
  attachmentDisposition,
  checkUrlLifetime,
  cleanContentType,
  cleanFileName,
  decodeFileNameHeader,
  FILE_OWNER_TYPES,
} from '../src/platform/files/file-rules';

describe('cleanFileName', () => {
  it.each([
    ['../../etc/passwd', '../../etc/passwd'],
    ['学生の成績.pdf', '学生の成績.pdf'],
    ['Cafe\u0301.txt', 'Caf\u00e9.txt'],
    [' spaced name .txt ', ' spaced name .txt '],
    ['a'.repeat(255), 'a'.repeat(255)],
    ['📄'.repeat(255), '📄'.repeat(255)],
  ])('takes %j as %j', (raw, clean) => {
    expect(cleanFileName(raw)).toBe(clean);
  });

  it.each([
    ['an empty name', ''],
    ['256 characters', 'a'.repeat(256)],
    ['a control character', 'bell\u0007.txt'],
    ['a newline', 'two\nlines.txt'],
    ['a zero-width space', 'hid\u200Bden.txt'],
    ['a direction override', 'evil\u202Etxt.exe'],
    ['a lone surrogate', 'broken\uD800.txt'],
    ['a value that is not text', 42],
  ])('refuses %s', (_case, raw) => {
    expect(cleanFileName(raw)).toBeUndefined();
  });
});

describe('cleanContentType', () => {
  it.each([
    ['application/pdf', 'application/pdf'],
    ['Text/Plain', 'text/plain'],
    [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['image/svg+xml', 'image/svg+xml'],
  ])('takes %j as %j', (raw, clean) => {
    expect(cleanContentType(raw)).toBe(clean);
  });

  it.each([
    '',
    'text',
    'text/',
    '/plain',
    'text/plain; charset=utf-8',
    'text/pla in',
    'text/plain/extra',
    'text/plaïn',
    `a/${'b'.repeat(254)}`,
  ])('refuses %j', (raw) => {
    expect(cleanContentType(raw)).toBeUndefined();
  });
});

describe('decodeFileNameHeader', () => {
  it.each([
    ['..%2F..%2Fetc%2Fpasswd', '../../etc/passwd'],
    ['%E5%AD%A6%E7%94%9F.txt', '学生.txt'],
    ["it's_(1)~*!.txt", "it's_(1)~*!.txt"],
  ])('decodes %j', (header, name) => {
    expect(decodeFileNameHeader(header)).toBe(name);
  });

  it.each(['%E0%A4', '%ZZ', '%', 'raw space', 'quote"d', 'non-ascii-é', '%ED%A0%80'])(
    'refuses %j',
    (header) => {
      expect(decodeFileNameHeader(header)).toBeUndefined();
    },
  );
});

describe('attachmentDisposition', () => {
  it.each([
    ['report.pdf', "attachment; filename*=UTF-8''report.pdf"],
    ['../../etc/passwd', "attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd"],
    ["it's (1) *.txt", "attachment; filename*=UTF-8''it%27s%20%281%29%20%2A.txt"],
    ['a;b,c"d\\e', "attachment; filename*=UTF-8''a%3Bb%2Cc%22d%5Ce"],
    ['学生.txt', "attachment; filename*=UTF-8''%E5%AD%A6%E7%94%9F.txt"],
  ])('names %j as %j', (name, disposition) => {
    expect(attachmentDisposition(name)).toBe(disposition);
  });
});

describe('checkUrlLifetime', () => {
  it.each([1, 300, 3600])('takes %d seconds', (seconds) => {
    expect(() => {
      checkUrlLifetime(seconds);
    }).not.toThrow();
  });

  it.each([0, -1, 3601, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses %d', (seconds) => {
    expect(() => {
      checkUrlLifetime(seconds);
    }).toThrow(RangeError);
  });
});

describe('FILE_OWNER_TYPES', () => {
  it('lists the owner types the database checks, the school itself first', () => {
    expect(FILE_OWNER_TYPES).toEqual(['institution', 'campus']);
  });
});
