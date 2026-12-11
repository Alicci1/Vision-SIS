// What the database itself refuses about operators, support grants, operator sessions and password setup tokens, as the
// app role and whatever the API does: the app cannot make an operator, give a grant to anyone else, stretch or reopen a
// grant, add a token or reuse one, and every session is either a member's or an operator's under a grant, never both
// or neither.
import { randomUUID } from 'node:crypto';
import type { Updateable } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { operatorActor } from '../src/platform/actor';
import type { PlatformPasswordSetup, PlatformSupportGrant } from '../src/platform/db/generated/db';
import { membershipIdOf } from './helpers/access';
import {
  addMembership,
  createAccount,
  createMember,
  sha256,
  startAuthFixture,
  type AuthFixture,
  type TestAccount,
} from './helpers/auth';
import { asTableOwner, createOperator, HOUR_MS, tenantEntries } from './helpers/operator';
import { createCampus, ctxFor, TEST_ACTOR, type TestInstitution } from './helpers/tenancy';

const PERMISSION_DENIED = /permission denied for table/;

/** A grant as the test writes it straight into the table. */
interface GrantRow {
  readonly institution: TestInstitution;
  readonly operator: TestAccount;
  readonly approvedBy: string;
  readonly hours?: number;
  readonly expiresInMs?: number;
}

/** One change to a password setup row, as the app role might try it. */
type SetupChange = Updateable<PlatformPasswordSetup>;

/** One change to a grant row, as the app role might try it. */
type GrantChange = Updateable<PlatformSupportGrant>;

/** A session as the test writes it straight into the table: its account and its links. */
interface SessionRow {
  readonly institution: TestInstitution;
  readonly account: TestAccount;
  readonly membershipId: string | null;
  readonly supportGrantId: string | null;
}

describe('operator rules in the database', () => {
  let fx: AuthFixture;
  let cciApprover: string;
  let oakApprover: string;

  beforeAll(async () => {
    fx = await startAuthFixture();
    const admin = await createMember(fx, [fx.cci, fx.oak]);
    cciApprover = await membershipIdOf(fx, admin, fx.cci);
    oakApprover = await membershipIdOf(fx, admin, fx.oak);
  });

  afterAll(async () => {
    await fx.close();
  });

  /** Inserts a grant as the app role in its school's transaction and returns its id. */
  async function insertGrant(grant: GrantRow): Promise<string> {
    const createdAt = fx.clock.now();
    const expiresAt = new Date(
      createdAt.getTime() + (grant.expiresInMs ?? (grant.hours ?? 1) * HOUR_MS),
    );
    return fx.tenantDb.run(ctxFor(grant.institution), async (trx) => {
      const row = await trx
        .insertInto('platform.support_grant')
        .values({
          institution_id: grant.institution.id,
          operator_account_id: grant.operator.id,
          approved_by_membership_id: grant.approvedBy,
          created_at: createdAt,
          expires_at: expiresAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    });
  }

  /** Inserts a session as the app role in its school's transaction. */
  async function insertSession(session: SessionRow): Promise<void> {
    const now = fx.clock.now();
    await fx.tenantDb.run(ctxFor(session.institution), (trx) =>
      trx
        .insertInto('platform.session')
        .values({
          institution_id: session.institution.id,
          account_id: session.account.id,
          membership_id: session.membershipId,
          support_grant_id: session.supportGrantId,
          token_hash: sha256(randomUUID()),
          account_epoch: '0',
          auth_method: 'password',
          created_at: now,
          expires_at: new Date(now.getTime() + HOUR_MS),
        })
        .execute(),
    );
  }

  /** Runs one update of a grant as the app role in CCI's transaction. */
  async function updateGrant(id: string, change: GrantChange): Promise<void> {
    await fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
      trx.updateTable('platform.support_grant').set(change).where('id', '=', id).execute(),
    );
  }

  it('does not let the app role make an account an operator', async () => {
    const account = await createAccount(fx);
    await expect(
      fx.systemDb.run(
        (trx) =>
          trx
            .updateTable('platform.account')
            .set({ is_operator: true })
            .where('id', '=', account.id)
            .execute(),
        { actor: TEST_ACTOR },
      ),
    ).rejects.toThrow(/permission denied for table account/);
  });

  it('refuses a grant to an account that is not an operator', async () => {
    const member = await createMember(fx, [fx.cci]);
    await expect(
      insertGrant({ institution: fx.cci, operator: member, approvedBy: cciApprover }),
    ).rejects.toThrow(/^support grant must name an operator account$/);
  });

  it('refuses a grant longer than 72 hours or one that ends as it starts', async () => {
    const operator = await createOperator(fx);
    const grant = { institution: fx.cci, operator, approvedBy: cciApprover };
    await insertGrant({ ...grant, hours: 72 });
    await expect(insertGrant({ ...grant, expiresInMs: 72 * HOUR_MS + 1 })).rejects.toThrow(
      /violates check constraint "support_grant_at_most_72_hours"/,
    );
    await expect(insertGrant({ ...grant, expiresInMs: 0 })).rejects.toThrow(
      /violates check constraint "support_grant_expires_after_creation"/,
    );
  });

  it('refuses a grant approved by a member of another school', async () => {
    const operator = await createOperator(fx);
    await expect(
      insertGrant({ institution: fx.cci, operator, approvedBy: oakApprover }),
    ).rejects.toThrow(/violates foreign key constraint "support_grant_approved_by_member"/);
  });

  it('lets the app role only revoke a grant, and only once', async () => {
    const operator = await createOperator(fx);
    const id = await insertGrant({ institution: fx.cci, operator, approvedBy: cciApprover });
    const later = new Date(fx.clock.now().getTime() + HOUR_MS);
    for (const change of [{ expires_at: later }, { created_at: later }]) {
      await expect(updateGrant(id, change)).rejects.toThrow(PERMISSION_DENIED);
    }
    await updateGrant(id, { revoked_at: fx.clock.now() });
    for (const reopened of [null, later]) {
      await expect(updateGrant(id, { revoked_at: reopened })).rejects.toThrow(
        /^revoked_at cannot change once set$/,
      );
    }
  });

  it('refuses a session with both links or neither', async () => {
    // A member of CCI who is also an operator with a grant there: either link alone would do.
    const both = await createOperator(fx);
    await addMembership(fx, both, fx.cci);
    const membershipId = await membershipIdOf(fx, both, fx.cci);
    const supportGrantId = await insertGrant({
      institution: fx.cci,
      operator: both,
      approvedBy: cciApprover,
    });
    const session = { institution: fx.cci, account: both };
    for (const links of [
      { membershipId, supportGrantId },
      { membershipId: null, supportGrantId: null },
    ]) {
      await expect(insertSession({ ...session, ...links })).rejects.toThrow(
        /violates check constraint "session_member_or_operator"/,
      );
    }
    await insertSession({ ...session, membershipId, supportGrantId: null });
    await insertSession({ ...session, membershipId: null, supportGrantId });
  });

  it('ties an operator session to a grant of its own school and its own account', async () => {
    const operator = await createOperator(fx);
    const other = await createOperator(fx);
    const supportGrantId = await insertGrant({
      institution: fx.cci,
      operator,
      approvedBy: cciApprover,
    });
    const underGrant = /violates foreign key constraint "session_under_grant"/;
    await expect(
      insertSession({ institution: fx.cci, account: other, membershipId: null, supportGrantId }),
    ).rejects.toThrow(underGrant);
    await expect(
      insertSession({ institution: fx.oak, account: operator, membershipId: null, supportGrantId }),
    ).rejects.toThrow(underGrant);
  });

  it('ties a member session to a membership of its own account', async () => {
    const ada = await createMember(fx, [fx.cci]);
    const bea = await createMember(fx, [fx.cci]);
    await expect(
      insertSession({
        institution: fx.cci,
        account: ada,
        membershipId: await membershipIdOf(fx, bea, fx.cci),
        supportGrantId: null,
      }),
    ).rejects.toThrow(/violates foreign key constraint "session_of_member"/);
  });

  it('lets the app role give a grant naming only its own columns', async () => {
    const operator = await createOperator(fx);
    const now = fx.clock.now();
    const grant = {
      institution_id: fx.cci.id,
      operator_account_id: operator.id,
      approved_by_membership_id: cciApprover,
      created_at: now,
      expires_at: new Date(now.getTime() + HOUR_MS),
    };
    for (const extra of [{ id: randomUUID() }, { revoked_at: now }]) {
      await expect(
        fx.tenantDb.run(ctxFor(fx.cci), (trx) =>
          trx
            .insertInto('platform.support_grant')
            .values({ ...grant, ...extra })
            .execute(),
        ),
      ).rejects.toThrow(PERMISSION_DENIED);
    }
  });

  it("records a school's change made in an operator's context under operator:<id>", async () => {
    const operator = await createOperator(fx);
    const ctx = { ...ctxFor(fx.cci), accountId: operator.id, actor: operatorActor(operator.id) };
    const campusId = await createCampus(fx.tenantDb, ctx, 'Campus changed under a grant');
    expect(await tenantEntries(fx, 'platform.campus', campusId)).toEqual([
      { action: 'insert', actor: `operator:${operator.id}` },
    ]);
  });

  it('never lets the app role add a password setup token, only mark one used, once', async () => {
    const account = await createAccount(fx, { password: null });
    const now = fx.clock.now();
    const values = {
      account_id: account.id,
      token_hash: sha256(randomUUID()),
      created_at: now,
      expires_at: new Date(now.getTime() + 24 * HOUR_MS),
    };
    await expect(
      fx.systemDb.run((trx) => trx.insertInto('platform.password_setup').values(values).execute(), {
        actor: TEST_ACTOR,
      }),
    ).rejects.toThrow(/permission denied for table password_setup/);
    // The operator commands write tokens as the table's owner.
    const row = await asTableOwner(fx, (trx) =>
      trx
        .insertInto('platform.password_setup')
        .values(values)
        .returning('id')
        .executeTakeFirstOrThrow(),
    );
    const update = async (change: SetupChange): Promise<void> => {
      await fx.systemDb.run(
        (trx) =>
          trx.updateTable('platform.password_setup').set(change).where('id', '=', row.id).execute(),
        { actor: TEST_ACTOR },
      );
    };
    await expect(update({ token_hash: sha256('another token') })).rejects.toThrow(
      PERMISSION_DENIED,
    );
    await expect(update({ expires_at: now })).rejects.toThrow(PERMISSION_DENIED);
    await update({ used_at: now });
    await expect(update({ used_at: null })).rejects.toThrow(/^used_at cannot change once set$/);
  });
});
