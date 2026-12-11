// A DNS label: 1 to 63 lowercase letters, digits or hyphens, not starting or ending with a hyphen.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const LABEL_PATTERN = new RegExp(`^${LABEL}$`);
const HOSTNAME_PATTERN = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);
const MAX_HOSTNAME_LENGTH = 253;
// ASCII only, checked before lowercasing: some non-ASCII letters lowercase to ASCII ones.
const HOST_HEADER_PATTERN = /^([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$/;
const MIN_PORT = 1;
const MAX_PORT = 65_535;

/** Where a host points: a slug under the base domain, or a custom domain to look up as it is. */
export type HostMatch =
  | { readonly kind: 'slug'; readonly slug: string }
  | { readonly kind: 'customDomain'; readonly domain: string };

/** True for an institution slug: one lowercase DNS label, the name of the school's address under the base domain. */
export function isSlug(value: string): boolean {
  return LABEL_PATTERN.test(value);
}

/** True for a plain lowercase hostname: labels joined by dots, with no port and no trailing dot. */
export function isHostname(value: string): boolean {
  return value.length <= MAX_HOSTNAME_LENGTH && HOSTNAME_PATTERN.test(value);
}

/** Reads a Host header as a lowercase hostname without its port. Null for anything that is not a plain hostname. */
export function parseHostHeader(header: string | undefined): string | null {
  if (header === undefined) {
    return null;
  }
  const match = HOST_HEADER_PATTERN.exec(header);
  if (match === null) {
    return null;
  }
  const [, name = '', port] = match;
  if (port !== undefined) {
    const portNumber = Number(port);
    if (portNumber < MIN_PORT || portNumber > MAX_PORT) {
      return null;
    }
  }
  const hostname = name.toLowerCase();
  return isHostname(hostname) ? hostname : null;
}

/**
 * Decides where a hostname points. Exactly one label under the base domain is a slug. The base domain itself
 * and deeper names under it match nothing: every address under the base domain belongs to slugs alone, so a
 * custom domain can never claim one. Any other hostname is a custom domain.
 */
export function matchHost(hostname: string, baseDomain: string): HostMatch | null {
  const suffix = `.${baseDomain}`;
  if (hostname === baseDomain) {
    return null;
  }
  if (hostname.endsWith(suffix)) {
    const slug = hostname.slice(0, -suffix.length);
    return LABEL_PATTERN.test(slug) ? { kind: 'slug', slug } : null;
  }
  return { kind: 'customDomain', domain: hostname };
}
