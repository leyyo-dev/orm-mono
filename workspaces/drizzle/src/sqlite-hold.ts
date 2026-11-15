import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';

/** A held connection: the database and how it is given back. */
interface SqliteLease {
  readonly native: DatabaseSync;
  readonly release: () => void;
}

/** What the hold needs of a leyyo SQLite connection; `lease()` exists from `@leyyo/sql-sqlite` 4.1.31. */
interface SqliteConnection {
  readonly native: DatabaseSync;
  lease?(): Promise<SqliteLease>;
}

/**
 * Holds the one SQLite connection of a leyyo driver for a statement or a whole transaction of
 * Drizzle, so the statements of other requests never run inside a Drizzle transaction (and are
 * never rolled back with it) and two transactions never begin on the connection at once.
 *
 * It holds the driver's own queue (`SqlSqlite.lease()`) when the driver has one, which the driver's
 * statements, its transactions, knex and Kysely wait in too; on an older driver it holds a queue
 * of its own, shared by every Drizzle instance on the connection. Inside a hold (the work of a
 * transaction) the statements run on the held connection at once.
 */
export class SqliteHold {
  /** One hold per connection, so the Drizzle instances sharing it share its queue. */
  private static readonly _holds = new WeakMap<object, SqliteHold>();
  private readonly _connection: SqliteConnection;
  private readonly _held = new AsyncLocalStorage<{ isHeld: boolean; native: DatabaseSync }>();
  /** The queue of an older driver without `lease()`: settles when the current hold ends. */
  private _queue: Promise<void> = Promise.resolve();

  private constructor(connection: SqliteConnection) {
    this._connection = connection;
  }

  /** The hold of a connection. */
  static of(connection: SqliteConnection): SqliteHold {
    let hold = SqliteHold._holds.get(connection);
    if (hold === undefined) {
      hold = new SqliteHold(connection);
      SqliteHold._holds.set(connection, hold);
    }
    return hold;
  }

  /** Runs `work` holding the connection; inside a hold it runs at once on the held one. */
  async run<T>(work: (native: DatabaseSync) => T | Promise<T>): Promise<T> {
    const held = this._held.getStore();
    if (held?.isHeld === true) {
      return await work(held.native);
    }
    const lease = await this._lease();
    const store = { isHeld: true, native: lease.native };
    try {
      return await this._held.run(store, () => work(lease.native));
    } finally {
      // Work the hold started and left running (not awaited) waits in the queue from now on.
      store.isHeld = false;
      lease.release();
    }
  }

  /** The driver's lease, or one of the own queue on an older driver. */
  private async _lease(): Promise<SqliteLease> {
    if (typeof this._connection.lease === 'function') {
      return this._connection.lease();
    }
    let release: () => void = () => undefined;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this._queue;
    this._queue = previous.then(() => next);
    await previous;
    try {
      return { native: this._connection.native, release };
    } catch (e) {
      release();
      throw e;
    }
  }
}
