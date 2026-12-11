import { Injectable } from '@nestjs/common';
import type { Updateable } from 'kysely';
import { Clock } from '../clock/clock';
import type { PlatformRole } from '../db/generated/db';
import { TenantDb } from '../db/tenant-db';
import type { RequestContext, Tx } from '../db/types';
import { isUniqueViolation } from '../db/unique-violation';
import { parseRoleId, type RoleId } from '../ids';
import { isPermissionKey, type PermissionKey } from './permissions';
import { keepingRoleManager } from './role-managers';
import { done, refused, type Outcome } from './role-outcome';
import {
  findLiveRole,
  insertKeys,
  liveKeyRows,
  lockLiveRole,
  ROLE_NAME_UNIQUE,
  roleView,
  type RoleRow,
  type RoleView,
} from './role-queries';

/** A new role: blank, with its own settings and keys, or a copy of a role of the institution. */
export type NewRole =
  | {
      readonly kind: 'blank';
      readonly name: string;
      readonly requiresMfa: boolean;
      readonly permissions: readonly PermissionKey[];
    }
  | { readonly kind: 'copy'; readonly name: string; readonly copyFromRoleId: RoleId };

/** A change to a role. What is absent stays as it is. */
export interface RoleChanges {
  readonly name?: string;
  readonly requiresMfa?: boolean;
}

/** What a new role starts with. */
interface Starting {
  readonly requiresMfa: boolean;
  readonly permissions: readonly PermissionKey[];
}

/** What a copy of the role starts with: its live keys and its MFA setting. Null when it is not a live role here. */
async function copied(trx: Tx, ctx: RequestContext, sourceId: RoleId): Promise<Starting | null> {
  const source = await findLiveRole(trx, ctx.institutionId, sourceId);
  if (source === undefined) {
    return null;
  }
  const keys = await liveKeyRows(trx, ctx.institutionId, [sourceId]);
  return {
    requiresMfa: source.requires_mfa,
    permissions: keys.map((key) => key.permission_key).filter(isPermissionKey),
  };
}

/**
 * The institution's roles: listed, created, changed and archived inside the context's institution, recorded under the
 * context's actor. Nothing is deleted: a removed key and an archived role are archived rows. A role that is archived,
 * another school's or unknown is refused as role_not_found. A change that would leave nobody who can manage roles is
 * refused as last_role_manager.
 */
@Injectable()
export class RoleService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly clock: Clock,
  ) {}

  /** The institution's live roles with their live keys, in code-point order of name. */
  async list(ctx: RequestContext): Promise<RoleView[]> {
    return this.tenantDb.run(ctx, async (trx) => {
      const roles = await trx
        .selectFrom('platform.role')
        .select(['id', 'name', 'requires_mfa'])
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .execute();
      const keys = await liveKeyRows(
        trx,
        ctx.institutionId,
        roles.map((role) => parseRoleId(role.id)),
      );
      const keysByRole = new Map<string, string[]>();
      for (const key of keys) {
        const held = keysByRole.get(key.role_id);
        if (held === undefined) {
          keysByRole.set(key.role_id, [key.permission_key]);
        } else {
          held.push(key.permission_key);
        }
      }
      return roles
        .map((role) => roleView(role, keysByRole.get(role.id) ?? []))
        .sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name));
    });
  }

  /** Creates the role. Refused when a copy's source is not a live role of the institution, or the name is taken. */
  async create(ctx: RequestContext, role: NewRole): Promise<Outcome<RoleView>> {
    try {
      return await this.tenantDb.run(ctx, async (trx) => {
        const starting = role.kind === 'blank' ? role : await copied(trx, ctx, role.copyFromRoleId);
        if (starting === null) {
          return refused('source_role_not_found');
        }
        const permissions = [...new Set(starting.permissions)];
        const created = await trx
          .insertInto('platform.role')
          .values({
            institution_id: ctx.institutionId,
            name: role.name,
            requires_mfa: starting.requiresMfa,
          })
          .returning(['id', 'name', 'requires_mfa'])
          .executeTakeFirstOrThrow();
        await insertKeys(trx, {
          institutionId: ctx.institutionId,
          roleId: parseRoleId(created.id),
          keys: permissions,
        });
        return done(roleView(created, permissions));
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error, ROLE_NAME_UNIQUE)) {
        return refused('role_name_taken');
      }
      throw error;
    }
  }

  /** Renames the role or changes whether it requires MFA. Refused when the role is not live or the name is taken. */
  async update(
    ctx: RequestContext,
    roleId: RoleId,
    changes: RoleChanges,
  ): Promise<Outcome<RoleView>> {
    try {
      return await this.tenantDb.run(ctx, async (trx) => {
        const role = await lockLiveRole(trx, ctx.institutionId, roleId);
        if (role === undefined) {
          return refused('role_not_found');
        }
        const set: Updateable<PlatformRole> = {};
        if (changes.name !== undefined) {
          set.name = changes.name;
        }
        if (changes.requiresMfa !== undefined) {
          set.requires_mfa = changes.requiresMfa;
        }
        // Nothing to change writes nothing, so the audit log records no empty change.
        const updated: RoleRow =
          Object.keys(set).length === 0
            ? role
            : await trx
                .updateTable('platform.role')
                .set(set)
                .where('id', '=', role.id)
                .returning(['id', 'name', 'requires_mfa'])
                .executeTakeFirstOrThrow();
        const keys = await liveKeyRows(trx, ctx.institutionId, [roleId]);
        return done(
          roleView(
            updated,
            keys.map((key) => key.permission_key),
          ),
        );
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error, ROLE_NAME_UNIQUE)) {
        return refused('role_name_taken');
      }
      throw error;
    }
  }

  /**
   * Makes the keys the role's whole set: archives each live key not among them and adds each one it lacks. Keys it
   * keeps are left as they are, so their history stays one row each. Refused when it would take platform.role.manage
   * from the last role manager.
   */
  async setPermissions(
    ctx: RequestContext,
    roleId: RoleId,
    permissions: readonly PermissionKey[],
  ): Promise<Outcome<RoleView>> {
    // Run with the institution's roles locked, so replacements of keys run one after the other.
    return keepingRoleManager(this.tenantDb, ctx, async (trx) => {
      const role = await findLiveRole(trx, ctx.institutionId, roleId);
      if (role === undefined) {
        return refused('role_not_found');
      }
      const wanted = new Set<string>(permissions);
      const live = await liveKeyRows(trx, ctx.institutionId, [roleId]);
      const removed = live.filter((key) => !wanted.has(key.permission_key)).map((key) => key.id);
      if (removed.length > 0) {
        await trx
          .updateTable('platform.role_permission')
          .set({ archived_at: this.clock.now() })
          .where('id', 'in', removed)
          .execute();
      }
      const held = new Set(live.map((key) => key.permission_key));
      await insertKeys(trx, {
        institutionId: ctx.institutionId,
        roleId,
        keys: [...new Set(permissions)].filter((key) => !held.has(key)),
      });
      return done(roleView(role, permissions));
    });
  }

  /**
   * Archives the role: from then on it grants nothing and requires nothing. Refused when it is not live, or when its
   * holders are the last role managers.
   */
  async archive(ctx: RequestContext, roleId: RoleId): Promise<Outcome<null>> {
    return keepingRoleManager(this.tenantDb, ctx, async (trx) => {
      const result = await trx
        .updateTable('platform.role')
        .set({ archived_at: this.clock.now() })
        .where('id', '=', roleId)
        .where('institution_id', '=', ctx.institutionId)
        .where('archived_at', 'is', null)
        .executeTakeFirst();
      return result.numUpdatedRows === 1n ? done(null) : refused('role_not_found');
    });
  }
}
