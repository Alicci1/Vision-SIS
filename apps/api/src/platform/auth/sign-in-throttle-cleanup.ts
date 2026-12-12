import { sql } from 'kysely';
import { z } from 'zod';
import { systemActor } from '../actor';
import type { SystemDb } from '../db/system-db';

/** How often the worker clears stale sign-in counters. */
export const SIGN_IN_THROTTLE_CLEANUP_EVERY_MS = 60 * 60_000;
/** Who the cleanup runs as. The table keeps no audit entries, but a SystemDb run that writes names its actor. */
const CLEANUP_ACTOR = systemActor('sign-in-throttle-cleanup');

const deletedSchema = z.object({ deleted: z.number().int().nonnegative() });

/**
 * Deletes the sign-in counters that no longer matter: no failure in the last 15 minutes and no lock still on, by the
 * database's clock. Through app_api.delete_stale_sign_in_throttle(), since the app role may delete from no table, and
 * which takes no time from the app, so no caller can clear a lockout early. Returns how many rows it deleted.
 */
export async function deleteStaleSignInThrottle(systemDb: SystemDb): Promise<number> {
  return systemDb.run(
    async (trx) => {
      const { rows } = await sql<{
        deleted: number;
      }>`select app_api.delete_stale_sign_in_throttle() as deleted`.execute(trx);
      return deletedSchema.parse(rows[0]).deleted;
    },
    { actor: CLEANUP_ACTOR },
  );
}
