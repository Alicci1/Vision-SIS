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

/**
 * The keys an operator holds, institution-wide, under a live support grant: an allow-list, deny by default. It leaves
 * out the two keys that decide who may enter the school, platform.role.manage and platform.institution.manage, so an
 * operator can neither change roles or assignments nor give, list or revoke grants, and the school can always revoke
 * the grant. It leaves out platform.integration.manage too: credentials or settings an operator saved for an
 * integration would keep working after the grant ends. A key added to PERMISSIONS later is denied to operators until it
 * is added here too, which needs a decision that a support grant should carry it: never a key that sets up access
 * lasting beyond the grant, such as single sign-on settings or credentials. A decision recorded for Ali (Task 10).
 */
export const OPERATOR_PERMISSION_KEYS = [
  'platform.campus.manage',
  'platform.custom_field.manage',
  'platform.audit.read',
  'platform.file.read',
  'platform.file.write',
] as const satisfies readonly PermissionKey[];

const KNOWN_KEYS: ReadonlySet<string> = new Set(PERMISSIONS);
const OPERATOR_KEYS: ReadonlySet<PermissionKey> = new Set(OPERATOR_PERMISSION_KEYS);

/** True when an operator under a live support grant holds the key. */
export function isOperatorKey(key: PermissionKey): boolean {
  return OPERATOR_KEYS.has(key);
}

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
