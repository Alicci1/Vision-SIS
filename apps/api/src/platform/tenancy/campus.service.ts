import { Injectable } from '@nestjs/common';
import { sql, type Updateable } from 'kysely';
import { z } from 'zod';
import { Clock } from '../clock/clock';
import { CustomFields } from '../custom-fields/custom-fields.service';
import { sameValues } from '../custom-fields/stored-values';
import type { PlatformCampus } from '../db/generated/db';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import { parseCampusId, type CampusId } from '../ids';

const ENTITY = 'campus';
const VALUES_PATH = 'customValues.';
const CAMPUS_COLUMNS = ['id', 'name', 'time_zone', 'custom_values'] as const;
const valuesSchema = z.record(z.string(), z.unknown());

/** A campus as the API shows it: custom values without the sensitive ones. */
export interface CampusView {
  readonly id: CampusId;
  readonly name: string;
  readonly timeZone: string;
  readonly customValues: Readonly<Record<string, unknown>>;
}

/** A new campus. */
export interface NewCampus {
  readonly name: string;
  readonly timeZone: string;
  readonly customValues: Readonly<Record<string, unknown>>;
}

/** A change to a campus. What is absent stays. */
export interface CampusChanges {
  readonly name?: string;
  readonly timeZone?: string;
  readonly customValues?: Readonly<Record<string, unknown>>;
}

/** The exact filter on one custom value: the key, and the text read as the field's data type. */
export interface CampusFilter {
  readonly key: string;
  readonly text: string;
}

interface CampusRow {
  readonly id: string;
  readonly name: string;
  readonly time_zone: string;
  readonly custom_values: unknown;
}

/**
 * The institution's campuses, read and written inside the context's institution, recorded under its actor. Custom
 * values are checked against the live definitions on every write of them. Nothing is deleted: a campus is archived. A
 * campus that is archived, unknown or another school's is not found (null).
 */
@Injectable()
export class CampusService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly customFields: CustomFields,
    private readonly clock: Clock,
  ) {}

  private async view(
    trx: Tx,
    ctx: RequestContext,
    rows: readonly CampusRow[],
  ): Promise<CampusView[]> {
    const valueSets = rows.map((row) => valuesSchema.parse(row.custom_values));
    const shown = await this.customFields.withoutSensitive(trx, {
      ctx,
      entityType: ENTITY,
      valueSets,
    });
    return rows.map((row, index) => ({
      id: parseCampusId(row.id),
      name: row.name,
      timeZone: row.time_zone,
      customValues: shown[index] ?? {},
    }));
  }

  /** The live campuses in code-point order of name, only those matching the filter when there is one. */
  async list(ctx: RequestContext, filter?: CampusFilter): Promise<CampusView[]> {
    return this.tenantDb.run(ctx, async (trx) => {
      let query = trx
        .selectFrom('platform.campus')
        .select(CAMPUS_COLUMNS)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null);
      if (filter !== undefined) {
        const containing = await this.customFields.containing(trx, {
          ctx,
          entityType: ENTITY,
          filter,
        });
        // Containment matches the GIN index on custom_values, but under the app role the planner never uses it:
        // jsonb_contains is not leakproof, so it cannot run before the row-security policy, and the institution's rows
        // are scanned. Accepted for Phase 0, a decision for Phase 1 (see 0014).
        query = query.where(sql<boolean>`custom_values @> ${JSON.stringify(containing)}::jsonb`);
      }
      const rows = await query
        .orderBy(sql`name collate "C"`)
        .orderBy('id')
        .execute();
      return this.view(trx, ctx, rows);
    });
  }

  /** The live campus, or null. */
  async get(ctx: RequestContext, id: CampusId): Promise<CampusView | null> {
    return this.tenantDb.run(ctx, async (trx) => {
      const row = await trx
        .selectFrom('platform.campus')
        .select(CAMPUS_COLUMNS)
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      return row === undefined ? null : ((await this.view(trx, ctx, [row]))[0] ?? null);
    });
  }

  /**
   * Creates the campus, the values of sensitive fields encrypted. Throws ValidationError when its custom values are
   * refused: nothing is written.
   */
  async create(ctx: RequestContext, campus: NewCampus): Promise<CampusView> {
    // Before the transaction: preparing the values may open transactions of its own.
    const prepared = await this.customFields.prepare({
      ctx,
      entityType: ENTITY,
      sent: campus.customValues,
      pathPrefix: VALUES_PATH,
    });
    return this.tenantDb.run(ctx, async (trx) => {
      const values = await this.customFields.newValues(trx, prepared);
      const row = await trx
        .insertInto('platform.campus')
        .values({
          institution_id: ctx.institutionId,
          name: campus.name,
          time_zone: campus.timeZone,
          custom_values: JSON.stringify(values),
        })
        .returning(CAMPUS_COLUMNS)
        .executeTakeFirstOrThrow();
      const [created] = await this.view(trx, ctx, [row]);
      if (created === undefined) {
        throw new Error('A created campus has no view');
      }
      return created;
    });
  }

  /**
   * Changes the campus, or returns null when it is not live. Custom values sent are overlaid on the stored ones and
   * checked together, sensitive ones encrypted (see CustomFields.changedValues); a change without them leaves them
   * untouched. Throws ValidationError when they are refused: nothing is written. Only what differs is written, so a
   * change to what the campus already holds writes nothing and the audit log records no empty change.
   */
  async update(
    ctx: RequestContext,
    id: CampusId,
    changes: CampusChanges,
  ): Promise<CampusView | null> {
    // Before the transaction: preparing the values may open transactions of their own.
    const prepared =
      changes.customValues === undefined
        ? null
        : await this.customFields.prepare({
            ctx,
            entityType: ENTITY,
            sent: changes.customValues,
            pathPrefix: VALUES_PATH,
          });
    return this.tenantDb.run(ctx, async (trx) => {
      const current = await trx
        .selectFrom('platform.campus')
        .select(CAMPUS_COLUMNS)
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) {
        return null;
      }
      const set: Updateable<PlatformCampus> = {};
      if (changes.name !== undefined && changes.name !== current.name) {
        set.name = changes.name;
      }
      if (changes.timeZone !== undefined && changes.timeZone !== current.time_zone) {
        set.time_zone = changes.timeZone;
      }
      if (prepared !== null) {
        const stored = valuesSchema.parse(current.custom_values);
        const changed = await this.customFields.changedValues(trx, prepared, stored);
        if (!sameValues(stored, changed)) {
          set.custom_values = JSON.stringify(changed);
        }
      }
      const row =
        Object.keys(set).length === 0
          ? current
          : await trx
              .updateTable('platform.campus')
              .set(set)
              .where('id', '=', id)
              .returning(CAMPUS_COLUMNS)
              .executeTakeFirstOrThrow();
      return (await this.view(trx, ctx, [row]))[0] ?? null;
    });
  }

  /** Archives the campus. False when it is not live. */
  async archive(ctx: RequestContext, id: CampusId): Promise<boolean> {
    return this.tenantDb.run(ctx, async (trx) => {
      const result = await trx
        .updateTable('platform.campus')
        .set({ archived_at: this.clock.now() })
        .where('id', '=', id)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n;
    });
  }
}
