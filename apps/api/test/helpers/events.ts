import { WorkNames } from '../../src/platform/background/work-name';
import { Dispatcher, type DispatcherOptions } from '../../src/platform/events/dispatcher';
import { Events, type EventHandler } from '../../src/platform/events/events.service';
import { CollectingLogger } from './app';
import { startBackgroundFixture, type BackgroundFixture } from './background';
import { TestClock } from './clock';
import { query } from './db';
import { ctxFor, seedInstitution, type TestInstitution } from './tenancy';

/** An outbox row as the app reads it. */
export interface OutboxRow {
  readonly id: string;
  readonly institution_id: string;
  readonly payload: unknown;
  readonly handlers: string[];
  readonly occurred_at: Date;
  readonly dispatched_at: Date | null;
  readonly attempts: number;
  readonly next_attempt_at: Date;
  readonly last_error_code: string | null;
}

/** A worker process's events side: its own registry of subscribers and a dispatcher over it. */
export interface EventsWorker {
  readonly events: Events;
  readonly dispatcher: Dispatcher;
}

/** The dispatcher options a test may change. */
export type DispatcherTuning = Pick<
  DispatcherOptions,
  'runTimeLimitMs' | 'lockTimeoutMs' | 'eventsPerTick'
>;

/** A handler that counts its calls. */
export interface CountingHandler {
  readonly calls: () => number;
  readonly handle: EventHandler;
}

/** A handler that counts its calls and does nothing else. */
export function counting(): CountingHandler {
  let calls = 0;
  return {
    calls: () => calls,
    handle: async (): Promise<void> => {
      calls += 1;
      await Promise.resolve();
    },
  };
}

/**
 * The database, two schools, and for each test a fresh event type, clock, logger and worker, for the events spec files.
 * Call start in beforeAll, next in beforeEach and close in afterAll.
 */
export class EventsTestBed {
  clock = new TestClock();
  logger = new CollectingLogger();
  type = '';
  events: Events;
  dispatcher: Dispatcher;
  #typeCount = 0;

  private constructor(
    readonly fx: BackgroundFixture,
    readonly a: TestInstitution,
    readonly b: TestInstitution,
  ) {
    const worker = this.newWorker();
    this.events = worker.events;
    this.dispatcher = worker.dispatcher;
  }

  /** Starts the database and seeds the two schools. */
  static async start(): Promise<EventsTestBed> {
    const fx = await startBackgroundFixture();
    return new EventsTestBed(
      fx,
      await seedInstitution(fx.systemDb),
      await seedInstitution(fx.systemDb),
    );
  }

  /** A new event type, clock, logger and worker for the next test. */
  next(): void {
    this.#typeCount += 1;
    this.type = `test.event-${String(this.#typeCount)}`;
    this.clock = new TestClock();
    this.logger = new CollectingLogger();
    const worker = this.newWorker();
    this.events = worker.events;
    this.dispatcher = worker.dispatcher;
  }

  /** A dispatcher over its own registry of subscribers, as another worker process would have. */
  newWorker(tuning: DispatcherTuning = {}): EventsWorker {
    const events = new Events(this.clock, new WorkNames());
    return {
      events,
      dispatcher: new Dispatcher({
        tenantDb: this.fx.tenantDb,
        systemDb: this.fx.systemDb,
        events,
        clock: this.clock,
        logger: this.logger,
        ...tuning,
      }),
    };
  }

  /** Publishes one event of this test's type at the school, through the registry given, in a transaction that commits. */
  async publish(
    school: TestInstitution,
    payload: object = {},
    events: Events = this.events,
  ): Promise<void> {
    await this.fx.tenantDb.run(ctxFor(school), (trx) =>
      events.publish(trx, { type: this.type, payload }),
    );
  }

  /** The outbox rows of this test's type at the school, oldest first, read as the app. */
  async outbox(school: TestInstitution): Promise<OutboxRow[]> {
    return this.fx.tenantDb.run(ctxFor(school), (trx) =>
      trx
        .selectFrom('platform.outbox_event')
        .select([
          'id',
          'institution_id',
          'payload',
          'handlers',
          'occurred_at',
          'dispatched_at',
          'attempts',
          'next_attempt_at',
          'last_error_code',
        ])
        .where('type', '=', this.type)
        .orderBy('occurred_at')
        .orderBy('id')
        .execute(),
    );
  }

  /** The one outbox row of this test's type at the school (a when absent). Throws when there is not exactly one. */
  async onlyEvent(school: TestInstitution = this.a): Promise<OutboxRow> {
    const rows = await this.outbox(school);
    const [row] = rows;
    if (rows.length !== 1 || row === undefined) {
      throw new Error(`Expected one outbox row, found ${String(rows.length)}`);
    }
    return row;
  }

  /** The handlers the one event of this test's type at the school has a delivery row for, sorted. */
  async deliveredTo(school: TestInstitution = this.a): Promise<string[]> {
    const event = await this.onlyEvent(school);
    const rows = await this.fx.tenantDb.run(ctxFor(school), (trx) =>
      trx
        .selectFrom('platform.event_delivery')
        .select('handler_name')
        .where('event_id', '=', event.id)
        .execute(),
    );
    return rows.map((row) => row.handler_name).sort();
  }

  /** How many campuses of any school have the name, read as the superuser. */
  async campusesNamed(name: string): Promise<number> {
    const { rows } = await query(
      this.fx.testDb.adminUrl,
      'select count(*)::int as n from platform.campus where name = $1',
      [name],
    );
    const [row] = rows;
    return typeof row?.['n'] === 'number' ? row['n'] : 0;
  }

  async close(): Promise<void> {
    await this.fx.close();
  }
}
