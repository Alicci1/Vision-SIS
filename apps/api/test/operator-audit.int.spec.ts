// pnpm api operator:global-audit [--since <ISO>] [--limit <n>]. Operators read the global audit log, which the app role
// can neither read nor write, through the table owner's connection. One JSON object per line, oldest first, the newest
// <limit> entries (100 unless asked, at most 1000) at or after --since, and a note on standard error when the limit left
// older ones out. A secret column appears only as named in secretColumnsChanged: its value is not in the log, so it
// cannot be printed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createAccount, sha256, startAuthFixture, type AuthFixture } from './helpers/auth';
import { query } from './helpers/db';
import { postPasswordSetup } from './helpers/operator';
import { createSchool, runCli, setupTokenOf, type CliRun } from './helpers/operator-cli';

const COMMAND = 'operator:global-audit';
const PASSWORD = 'an invented rowan passphrase';
const DEFAULT_LIMIT = 100;
const rowSchema = z.record(z.string(), z.unknown()).nullable();
const entrySchema = z.strictObject({
  seq: z.string().regex(/^\d+$/),
  at: z.iso.datetime(),
  table: z.string(),
  rowId: z.uuid(),
  action: z.enum(['insert', 'update']),
  actor: z.string(),
  oldRow: rowSchema,
  newRow: rowSchema,
  secretColumnsChanged: z.array(z.string()),
});
type Entry = z.infer<typeof entrySchema>;

describe('operator:global-audit', () => {
  let fx: AuthFixture;
  let accountId: string;
  let token: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    // A school made by the command, whose administrator then sets a password: entries with secrets on two tables.
    const created = await createSchool(fx, { slug: 'rowan', adminEmail: 'head@rowan.test' });
    token = setupTokenOf(created, 'rowan.test.local');
    await postPasswordSetup(fx.api, 'rowan.test.local', { token, password: PASSWORD }).expect(204);
    const { rows } = await query(
      fx.testDb.adminUrl,
      "select id from platform.account where email = 'head@rowan.test'",
    );
    accountId = z.object({ id: z.uuid() }).parse(rows[0]).id;
  });

  afterAll(async () => {
    await fx.close();
  });

  /** The entries the run printed. Standard error holds one note exactly when the limit left older entries out. */
  function entriesOf(result: CliRun, leftOut: number | null = null): Entry[] {
    expect(result.exitCode).toBe(0);
    expect(result.err).toEqual(
      leftOut === null
        ? []
        : [
            `Printed only the newest ${String(leftOut)} entries: older ones were left out. Narrow with --since, or raise --limit (at most 1000).`,
          ],
    );
    return result.out.map((line) => entrySchema.parse(JSON.parse(line)));
  }

  it('prints the log as JSON lines, oldest first, with secret columns named but never shown', async () => {
    const entries = entriesOf(await runCli(fx, [COMMAND, '--limit', '1000']));
    const seqs = entries.map((entry) => BigInt(entry.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : 1)));
    // The administrator's account, and its setup token's row, which names the account.
    const isAdmins = (entry: Entry): boolean =>
      entry.table === 'platform.account'
        ? entry.rowId === accountId
        : entry.newRow?.['account_id'] === accountId;
    const of = (table: string): unknown[] =>
      entries
        .filter((entry) => entry.table === table && isAdmins(entry))
        .map((entry) => [entry.action, entry.actor, entry.secretColumnsChanged]);
    expect(of('platform.account')).toEqual([
      ['insert', 'system:create-institution', []],
      ['update', `account:${accountId}`, ['password_hash']],
    ]);
    expect(of('platform.password_setup')).toEqual([
      ['insert', 'system:create-institution', ['token_hash']],
      ['update', `account:${accountId}`, []],
    ]);
    for (const entry of entries) {
      for (const row of [entry.oldRow, entry.newRow]) {
        expect(Object.keys(row ?? {})).not.toContain('password_hash');
        expect(Object.keys(row ?? {})).not.toContain('token_hash');
      }
    }
    const { rows } = await query(
      fx.testDb.adminUrl,
      'select password_hash as "passwordHash" from platform.account where id = $1',
      [accountId],
    );
    const passwordHash = z.object({ passwordHash: z.string() }).parse(rows[0]).passwordHash;
    const printed = JSON.stringify(entries);
    const tokenHash = sha256(token);
    for (const secret of [
      PASSWORD,
      passwordHash,
      ...passwordHash.split('$').slice(-2),
      token,
      tokenHash.toString('hex'),
      tokenHash.toString('base64'),
    ]) {
      expect(printed).not.toContain(secret);
    }
  });

  it('prints the newest entries asked for, 100 unless asked, at or after --since', async () => {
    for (let n = 0; n <= DEFAULT_LIMIT; n += 1) {
      await createAccount(fx, { password: null });
    }
    const all = entriesOf(await runCli(fx, [COMMAND, '--limit', '1000']));
    expect(all.length).toBeGreaterThan(DEFAULT_LIMIT);
    expect(entriesOf(await runCli(fx, [COMMAND]), DEFAULT_LIMIT)).toEqual(
      all.slice(-DEFAULT_LIMIT),
    );
    expect(entriesOf(await runCli(fx, [COMMAND, '--limit', '2']), 2)).toEqual(all.slice(-2));
    const middle = all[Math.floor(all.length / 2)];
    if (middle === undefined) {
      throw new Error('Expected entries');
    }
    const since = entriesOf(await runCli(fx, [COMMAND, '--since', middle.at, '--limit', '1000']));
    expect(since).toEqual(all.filter((entry) => entry.at >= middle.at));
    expect(entriesOf(await runCli(fx, [COMMAND, '--since', '2999-01-01T00:00:00Z']))).toEqual([]);
  });

  it('notes on standard error only when the limit leaves entries out', async () => {
    const all = entriesOf(await runCli(fx, [COMMAND, '--limit', '1000']));
    const count = String(all.length);
    // Exactly as many entries as the limit: nothing is left out, so there is no note.
    expect(entriesOf(await runCli(fx, [COMMAND, '--limit', count]))).toEqual(all);
    const fewer = all.length - 1;
    expect(entriesOf(await runCli(fx, [COMMAND, '--limit', String(fewer)]), fewer)).toEqual(
      all.slice(1),
    );
  });
});
