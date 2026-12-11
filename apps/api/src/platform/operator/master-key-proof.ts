import { InstitutionKeyError, type InstitutionKeyFailure } from '../crypto/crypto-errors';
import { parseInstitutionId, type InstitutionId } from '../ids';
import type { CommandContext } from './command-context';

/** Whether the command's master key is the one the data keys already made are wrapped under. */
export type MasterKeyProof =
  | { readonly kind: 'proven' }
  /** No institution has a data key yet, so there is nothing to prove the master key on. */
  | { readonly kind: 'nothing_to_prove' }
  | {
      readonly kind: 'refused';
      readonly institutionId: InstitutionId;
      readonly reason: InstitutionKeyFailure;
    };

/**
 * Proves the command's master key before it writes anything: the first data key found, in institution id order, must
 * unwrap under it. Reads only, one institution's transaction at a time, as row security on the keys requires; an
 * institution without a key is passed over. With no data key anywhere there is nothing to compare with, so the first
 * school's key is made under whatever master key the command was given: a known limit.
 */
export async function proveMasterKey(
  context: Pick<CommandContext, 'systemDb' | 'keys'>,
): Promise<MasterKeyProof> {
  const institutions = await context.systemDb.run((trx) =>
    trx.selectFrom('platform.institution').select('id').orderBy('id').execute(),
  );
  for (const row of institutions) {
    const institutionId = parseInstitutionId(row.id);
    try {
      await context.keys.forReading(institutionId);
      return { kind: 'proven' };
    } catch (error: unknown) {
      if (!(error instanceof InstitutionKeyError)) {
        throw error;
      }
      if (error.reason !== 'missing') {
        return { kind: 'refused', institutionId, reason: error.reason };
      }
    }
  }
  return { kind: 'nothing_to_prove' };
}
