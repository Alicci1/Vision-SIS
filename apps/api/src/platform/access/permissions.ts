/**
 * Every permission key the API defines. A school's roles are sets of these, and a route names the one it needs. Later
 * modules append their keys here. The database stores keys as text, so a key is never a row to link to.
 */
export const PERMISSIONS = [
  'platform.institution.manage',
  'platform.campus.manage',
  'platform.role.manage',
  'platform.custom_field.manage',
  'platform.integration.manage',
  'platform.audit.read',
  'platform.file.read',
  'platform.file.write',
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

const KNOWN_KEYS: ReadonlySet<string> = new Set(PERMISSIONS);

/** True when value is a key the API defines. */
export function isPermissionKey(value: unknown): value is PermissionKey {
  return typeof value === 'string' && KNOWN_KEYS.has(value);
}

/** The values as permission keys. Throws for a value that is not one: call it on values a request already validated. */
export function parsePermissionKeys(values: readonly string[]): PermissionKey[] {
  return values.map((value) => {
    if (!isPermissionKey(value)) {
      throw new Error('Unknown permission key');
    }
    return value;
  });
}

/** The keys given, each once, in code-point order, so every list of keys the API returns is in the same order. */
export function sortedKeys(keys: Iterable<PermissionKey>): PermissionKey[] {
  return [...new Set(keys)].sort();
}
