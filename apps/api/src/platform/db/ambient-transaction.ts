import type {
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  UnknownRow,
} from 'kysely';
import type { RequestContext, Tx } from './types';

/** Why a run with an ambient context is refused once its transaction has ended. */
export const ENDED = 'The transaction of this context has ended';
/** Why everything is refused once a joined run broke the transaction's rules. */
export const BROKEN = 'This transaction is broken: it cannot commit';

/** A transaction that runAsAmbient opened, shared with every run of its context object while its fn runs. */
export interface AmbientTransaction {
  readonly ctx: RequestContext;
  /** The transaction itself, for the runner and for the savepoints. */
  readonly trx: Tx;
  /** The transaction as joined runs get it: every statement through it is refused once it is closing or broken. */
  guarded: Tx;
  /**
   * False from the moment runAsAmbient's fn has settled, before COMMIT or ROLLBACK is sent: every run with the context,
   * and every statement through guarded, is refused from then on.
   */
  open: boolean;
  /**
   * True once a joined run broke the transaction's rules: it ended while a run inside it was still open, or its rollback
   * to its savepoint failed. No later join or statement through guarded is allowed, and runAsAmbient rejects, so
   * nothing of the transaction commits.
   */
  broken: boolean;
  /** The innermost joined run that is open, or null when none is: only code running inside it may join next. */
  innermost: object | null;
  /** How many joined runs are open, one inside the next. Names their savepoints. */
  depth: number;
}

/** Where code runs relative to an ambient transaction: inside which of its joined runs. */
export interface AmbientFrame {
  readonly ambient: AmbientTransaction;
  /** The joined run this code runs inside, or null for the runner's own fn. */
  readonly run: object | null;
}

/** Throws unless the ambient transaction is open and unbroken. */
export function assertUsable(ambient: AmbientTransaction): void {
  if (!ambient.open) {
    throw new Error(ENDED);
  }
  if (ambient.broken) {
    throw new Error(BROKEN);
  }
}

/**
 * Checks, on every statement through the trx handed to joined runs, that the ambient transaction is still usable, so a
 * statement of work a handler left running is refused before it reaches the connection: once COMMIT or ROLLBACK is on
 * its way, the connection would run it outside the transaction.
 */
class AmbientGuard implements KyselyPlugin {
  constructor(private readonly ambient: AmbientTransaction) {}

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    assertUsable(this.ambient);
    return args.node;
  }

  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return Promise.resolve(args.result);
  }
}

/** A new ambient transaction over trx for ctx: open, unbroken, with no joined run. */
export function newAmbientTransaction(ctx: RequestContext, trx: Tx): AmbientTransaction {
  const ambient: AmbientTransaction = {
    ctx,
    trx,
    guarded: trx,
    open: true,
    broken: false,
    innermost: null,
    depth: 0,
  };
  ambient.guarded = trx.withPlugin(new AmbientGuard(ambient));
  return ambient;
}
