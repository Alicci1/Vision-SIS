import type { OperatorConfig } from '../config/config';
import type { Clock } from '../platform/clock/clock';
import { Crypto } from '../platform/crypto/crypto.service';
import { createDatabase } from '../platform/db/pool';
import { SystemDb } from '../platform/db/system-db';
import { TenantDb } from '../platform/db/tenant-db';
import type { CommandContext } from '../platform/operator/command-context';

// The owner of every table, as migrations run. NOLOGIN: the connection logs in with the migrator URL and takes it.
const TABLE_OWNER = 'visionsis_migrator';

/** An operator command's context over the table owner's connection, and the way to close that connection. */
export interface OwnerConnection extends CommandContext {
  readonly close: () => Promise<void>;
}

/**
 * Opens the table owner's connection for an operator command: the migrator URL, as migrations use it, with every
 * connection taking the visionsis_migrator role as it opens. So the commands write global tables as their owner, and
 * the app role never needs write grants for them. Row security still applies to tenant tables (it is forced), so the
 * commands reach them through TenantDb and SystemDb like the app. Data keys are made under the configured master key,
 * the same one the API uses. Call close() when done.
 */
export function openOwnerConnection(
  config: OperatorConfig,
  clock: Clock,
  onPoolError: (error: Error) => void,
): OwnerConnection {
  const db = createDatabase({ url: config.DATABASE_URL_MIGRATOR, role: TABLE_OWNER, onPoolError });
  const tenantDb = new TenantDb(db);
  return {
    systemDb: new SystemDb(db),
    tenantDb,
    keys: new Crypto(tenantDb, config.VISIONSIS_MASTER_KEY),
    clock,
    baseDomain: config.BASE_DOMAIN,
    close: () => db.destroy(),
  };
}
