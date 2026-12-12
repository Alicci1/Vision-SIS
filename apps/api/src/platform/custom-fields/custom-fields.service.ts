import { Injectable } from '@nestjs/common';
import { Crypto } from '../crypto/crypto.service';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import { loadDefinitions } from './definition-queries';
import { filterValue } from './field-filter';
import { needsCipher, valuesToStore, type CustomValues, type ValueCipher } from './stored-values';
import { invalidProperties } from './validation-error';
import { cleanValues } from './value-rules';

/** Whose custom values: the context's institution, and one entity type. */
export interface ValueScope {
  readonly ctx: RequestContext;
  readonly entityType: string;
}

/** Values to check. Refused keys are named with pathPrefix in front. */
export interface ValuesToCheck extends ValueScope {
  readonly values: CustomValues;
  readonly pathPrefix?: string;
}

/** A write of custom values onto one record. Refused keys are named with pathPrefix in front. */
export interface ValuesToWrite extends ValueScope {
  /** What the client sent. A key left out stays as it is, and null clears the value. */
  readonly sent: CustomValues;
  readonly pathPrefix?: string;
}

/** A write of custom values onto one record, prepared by CustomFields.prepare before its transaction opens. */
export interface PreparedValues extends ValueScope {
  readonly sent: CustomValues;
  readonly pathPrefix: string;
  readonly cipher: ValueCipher | null;
}

/** Sets of stored values to show. */
export interface ValueSets extends ValueScope {
  readonly valueSets: readonly CustomValues[];
}

/** A filter on one custom value: the key, and the text read as the field's data type. */
export interface ValueFilter extends ValueScope {
  readonly filter: { readonly key: string; readonly text: string };
}

/**
 * Checks and cleans the custom values of records against their school's definitions. Definitions are read on every call,
 * inside the transaction of the caller where there is one (the methods that take a Tx), never cached, so a change to a
 * definition applies to the next write.
 *
 * Sensitive fields are write-only in Phase 0: their values are stored encrypted with the institution's key, never in
 * plaintext, so neither custom_values nor the audit log holds one, and they are left out of everything the API returns
 * and of every filter. Nothing decrypts them until a later phase adds a permission to read them and a record of who did.
 * Whether a field is sensitive is fixed when it is made.
 */
@Injectable()
export class CustomFields {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly crypto: Crypto,
  ) {}

  /**
   * The values cleaned against the live definitions of the entity type at the context's institution, or ValidationError.
   * It checks only: values to store go through prepare and newValues or changedValues, which encrypt sensitive ones.
   * Opens its own transaction: do not call it inside TenantDb.run, which would hold two connections at once and read
   * definitions a caller's own transaction has not committed. Inside a transaction use validateIn.
   */
  async validate(
    ctx: RequestContext,
    entityType: string,
    values: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.tenantDb.run(ctx, (trx) => this.validateIn(trx, { ctx, entityType, values }));
  }

  /** As validate, inside the caller's transaction. */
  async validateIn(trx: Tx, check: ValuesToCheck): Promise<Record<string, unknown>> {
    const { ctx, entityType, values, pathPrefix = '' } = check;
    const definitions = await loadDefinitions(trx, {
      institutionId: ctx.institutionId,
      entityType,
      scope: 'live',
    });
    return cleanValues(definitions, values, pathPrefix);
  }

  /**
   * Prepares a write of the values sent: resolves the institution's cipher when a value that is not null is sent for a
   * sensitive field, or for a key with no definition yet (see needsCipher). Reads the definitions and resolves the cipher
   * in transactions of their own (Crypto.forWriting): call it before TenantDb.run, never inside, then pass what it
   * returns to newValues or changedValues inside the transaction.
   */
  async prepare(write: ValuesToWrite): Promise<PreparedValues> {
    const { ctx, entityType, sent, pathPrefix = '' } = write;
    // Reading the definitions costs a transaction: only when a value is sent at all.
    const sendsValue = Object.values(sent).some((item) => item !== null && item !== undefined);
    const definitions = sendsValue
      ? await this.tenantDb.run(ctx, (trx) =>
          loadDefinitions(trx, { institutionId: ctx.institutionId, entityType, scope: 'all' }),
        )
      : [];
    const cipher = needsCipher(definitions, sent)
      ? await this.crypto.forWriting(ctx.institutionId)
      : null;
    return { ctx, entityType, sent, pathPrefix, cipher };
  }

  /** The values a new record stores: as changedValues, over no stored values. */
  async newValues(trx: Tx, prepared: PreparedValues): Promise<Record<string, unknown>> {
    return this.changedValues(trx, prepared, {});
  }

  /**
   * The values a record stores after the change: its stored values overlaid with the ones sent, checked against the
   * live definitions, the values of sensitive fields encrypted (see valuesToStore). Throws ValidationError when a value
   * is refused: nothing is encrypted.
   */
  async changedValues(
    trx: Tx,
    prepared: PreparedValues,
    stored: CustomValues,
  ): Promise<Record<string, unknown>> {
    const { ctx, entityType, sent, pathPrefix, cipher } = prepared;
    const definitions = await loadDefinitions(trx, {
      institutionId: ctx.institutionId,
      entityType,
      scope: 'all',
    });
    return valuesToStore({ definitions, stored, sent, cipher, pathPrefix });
  }

  /**
   * The sets of stored values without the values of sensitive fields, for a response. A key with no definition is left
   * out too: nothing says whether it is sensitive.
   */
  async withoutSensitive(trx: Tx, sets: ValueSets): Promise<Record<string, unknown>[]> {
    const { ctx, entityType, valueSets } = sets;
    const definitions = await loadDefinitions(trx, {
      institutionId: ctx.institutionId,
      entityType,
      scope: 'all',
    });
    const shown = new Set(
      definitions.filter((definition) => !definition.sensitive).map((definition) => definition.key),
    );
    return valueSets.map((values) =>
      Object.fromEntries(Object.entries(values).filter(([key]) => shown.has(key))),
    );
  }

  /**
   * What custom_values must contain for a record to match "this field has this value", for a containment filter. The GIN
   * index on custom_values serves such a filter only for a role that bypasses row security: under the app role
   * jsonb_contains is not leakproof, so the planner cannot use the index before the row-security policy and scans the
   * institution's rows. Accepted for Phase 0, a decision for Phase 1. 400 when the key is not a live, non-sensitive field
   * of the entity type (customKey), or when the text is refused by the rules of a write (customValue: wrong_type or
   * not_an_option).
   */
  async containing(trx: Tx, query: ValueFilter): Promise<Record<string, unknown>> {
    const { ctx, entityType, filter } = query;
    const definitions = await loadDefinitions(trx, {
      institutionId: ctx.institutionId,
      entityType,
      scope: 'live',
    });
    const definition = definitions.find((candidate) => candidate.key === filter.key);
    if (definition === undefined || definition.sensitive) {
      throw invalidProperties('The request is not valid.', {
        customKey: 'must be the key of a live custom field that can be filtered on',
      });
    }
    const outcome = filterValue(definition, filter.text);
    if (outcome.kind !== 'value') {
      throw invalidProperties('The request is not valid.', {
        customValue: outcome.kind === 'refused' ? outcome.reason : 'wrong_type',
      });
    }
    return Object.fromEntries([[definition.key, outcome.value]]);
  }
}
