import type { Clock } from '../clock/clock';
import type { SystemDb } from '../db/system-db';
import type { TenantDb } from '../db/tenant-db';
import type { InstitutionId } from '../ids';

/**
 * The institutions' data keys under the command's master key, as Crypto gives them. Each call opens its own
 * transaction, so neither is ever called inside one.
 */
export interface InstitutionKeyMaker {
  /** Makes the institution's data key on its first use, as Crypto.forWriting does. */
  readonly forWriting: (institutionId: InstitutionId) => Promise<unknown>;
  /**
   * Unwraps the institution's data key, as Crypto.forReading does: throws InstitutionKeyError (missing) when it has none,
   * and InstitutionKeyError when the key does not unwrap under the master key.
   */
  readonly forReading: (institutionId: InstitutionId) => Promise<unknown>;
}

/** Where an operator command prints, one line at a time: to standard output, or to standard error. */
export interface CommandOutput {
  readonly line: (text: string) => void;
  readonly error: (text: string) => void;
}

/**
 * What an operator command works with: TenantDb and SystemDb over the table owner's connection (never the app role's,
 * which has no global write grants for this), the data key maker, the clock, and the base domain for links.
 */
export interface CommandContext {
  readonly systemDb: SystemDb;
  readonly tenantDb: TenantDb;
  readonly keys: InstitutionKeyMaker;
  readonly clock: Clock;
  readonly baseDomain: string;
}

/**
 * How an operator command ends. failed: nothing it was asked for was done, or it stopped on an error. usage: the
 * arguments were refused before anything was connected to. keyNotCreated: the institution was created, but its data
 * key was not made afterwards.
 */
export const EXIT_CODES = { ok: 0, failed: 1, usage: 2, keyNotCreated: 3 } as const;
export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/** An error's own message, or a fixed text for anything thrown that is not an Error. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
