import { cleanText } from '../custom-fields/value-rules';

/** The largest file the API stores: 25 MiB. The database checks the same limit on size_bytes. */
export const MAX_FILE_BYTES = 26_214_400;
/** The longest file name, in code points. */
export const MAX_FILE_NAME_LENGTH = 255;
/** The longest content type. */
export const MAX_CONTENT_TYPE_LENGTH = 255;
/** How long a download URL works when no lifetime is given, in seconds. */
export const DEFAULT_URL_LIFETIME_SECONDS = 300;
/** The longest a download URL may work, in seconds. */
export const MAX_URL_LIFETIME_SECONDS = 3600;
const MIN_URL_LIFETIME_SECONDS = 1;

/**
 * What may own a file. Mirrors the database: the check file_object_owner_type_known and the exclusive arc
 * file_object_owner_arc in platform.file_object, where each kind but the school itself has a foreign key column of its
 * own. A later module that owns files adds its kind here, and in the same migration its kind to both checks, its column
 * with a composite foreign key, and the null-check of its column to every other kind.
 */
export const FILE_OWNER_TYPES = ['institution', 'campus'] as const;
export type FileOwnerType = (typeof FILE_OWNER_TYPES)[number];

const OWNER_TYPES: ReadonlySet<string> = new Set(FILE_OWNER_TYPES);

/** True when value is a kind of file owner. */
export function isFileOwnerType(value: unknown): value is FileOwnerType {
  return typeof value === 'string' && OWNER_TYPES.has(value);
}

/**
 * The file name in Unicode NFC, or undefined when it is not one: 1 to 255 characters, with no control or format
 * characters and no lone surrogate, by the rule custom-field text values follow. Slashes, dots and any script are kept
 * as given: a name is metadata only and never reaches a path, a storage key or a log line.
 */
export function cleanFileName(raw: unknown): string | undefined {
  const name = cleanText(raw, MAX_FILE_NAME_LENGTH, false);
  return name === '' ? undefined : name;
}

// An HTTP token (RFC 9110 section 5.6.2) in lowercase, on each side of the slash.
const MEDIA_TYPE = /^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+$/;

/**
 * The content type in lowercase, or undefined when it is not a media type: type/subtype with no parameters, at most 255
 * characters. Taken as the uploader states it: the bytes are never sniffed.
 */
export function cleanContentType(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const contentType = raw.toLowerCase();
  return contentType.length <= MAX_CONTENT_TYPE_LENGTH && MEDIA_TYPE.test(contentType)
    ? contentType
    : undefined;
}

// What encodeURIComponent writes: the characters it leaves as they are, and %XX escapes.
const PERCENT_ENCODED = /^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-Fa-f]{2})*$/;

/**
 * The name an X-File-Name header carries, percent-encoded UTF-8 as encodeURIComponent writes it, or undefined when the
 * header is not that: any other character, a broken escape, or bytes that are not UTF-8.
 */
export function decodeFileNameHeader(header: string): string | undefined {
  if (!PERCENT_ENCODED.test(header)) {
    return undefined;
  }
  try {
    return decodeURIComponent(header);
  } catch {
    // URIError: an escape that is not UTF-8.
    return undefined;
  }
}

// encodeURIComponent leaves these as they are, but RFC 8187 does not allow them in a value.
const NOT_ATTR_CHAR = /['()*]/g;

/**
 * The Content-Disposition of a download: an attachment, so a browser saves it rather than shows it, named in RFC 8187
 * form (UTF-8, percent-encoded), so no name can break out of the header.
 */
export function attachmentDisposition(name: string): string {
  const encoded = encodeURIComponent(name).replace(
    NOT_ATTR_CHAR,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename*=UTF-8''${encoded}`;
}

/** Throws RangeError unless seconds is a whole number of seconds from 1 to 3600: a download URL's lifetime. */
export function checkUrlLifetime(seconds: number): void {
  if (
    !Number.isInteger(seconds) ||
    seconds < MIN_URL_LIFETIME_SECONDS ||
    seconds > MAX_URL_LIFETIME_SECONDS
  ) {
    throw new RangeError(
      `A download URL lives ${String(MIN_URL_LIFETIME_SECONDS)} to ${String(MAX_URL_LIFETIME_SECONDS)} whole seconds`,
    );
  }
}

/**
 * When a URL issued at the moment, for the lifetime, stops working: the lifetime from the whole second the moment falls
 * in, as an S3 presigned URL counts it (its date has no fraction of a second).
 */
export function urlExpiry(issuedAt: Date, lifetimeSeconds: number): Date {
  return new Date((Math.floor(issuedAt.getTime() / 1000) + lifetimeSeconds) * 1000);
}
