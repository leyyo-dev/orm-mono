import { AsyncLocalStorage } from 'node:async_hooks';
import { Transaction, type Sequelize, type TransactionOptions } from 'sequelize';

/** The work of a managed transaction. */
type TransactionWork = (transaction: Transaction) => PromiseLike<unknown>;

/** `transaction` of a Sequelize instance, with its overloads left out. */
type StartTransaction = (options?: TransactionOptions, work?: TransactionWork) => Promise<unknown>;

/**
 * The transactions of a Sequelize instance on SQLite: each starts with the write lock
 * (`BEGIN IMMEDIATE`), as those of `@leyyo/sql-sqlite`, since SQLite refuses at once, whatever the
 * busy timeout, a write after a read of the same transaction when another connection wrote in
 * between. One with `readOnly: true` stays deferred, and the `type` of a transaction or the
 * `transactionType` of `.native(...)` wins.
 *
 * Sequelize opens a connection for every transaction, and sqlite3 waits for the lock in a thread
 * of Node's pool (four by default): a few transactions waiting so would leave no thread for the
 * one that holds the lock. So those that take the lock wait for each other here, in order, before
 * they ask SQLite, which then only has other processes to wait for.
 */
export class SequelizeSqliteSerial {
  /** Settles when the last transaction in the queue ended. */
  private _tail: Promise<void> = Promise.resolve();
  /** Set in the work of a managed transaction while it holds the lock. */
  private readonly _inside = new AsyncLocalStorage<{ isHeld: boolean }>();
  private readonly _type: Transaction.TYPES | undefined;
  private readonly _waitMs: number;

  private constructor(type: Transaction.TYPES | undefined, waitMs: number) {
    this._type = type;
    this._waitMs = waitMs;
  }

  /**
   * Makes the transactions of an instance so; called once, right after it is created.
   * `type` is the application's own `transactionType`, `waitMs` how long a transaction waits for
   * those before it (0: as long as it takes) until it asks SQLite itself.
   */
  static attach(sequelize: Sequelize, type: Transaction.TYPES | undefined, waitMs: number): void {
    const serial = new SequelizeSqliteSerial(type, waitMs);
    const own = sequelize.transaction.bind(sequelize) as StartTransaction;
    Object.defineProperty(sequelize, 'transaction', {
      value: (options?: TransactionOptions | TransactionWork, work?: TransactionWork) =>
        typeof options === 'function'
          ? serial._start(own, {}, options)
          : serial._start(own, options ?? {}, work),
      configurable: true,
      writable: true,
    });
  }

  /** Starts a transaction, after those before it when it takes the lock. */
  private async _start(
    own: StartTransaction,
    options: TransactionOptions,
    work: TransactionWork | undefined,
  ): Promise<unknown> {
    // A savepoint of an open transaction.
    if (options.transaction !== undefined && options.transaction !== null) {
      return own(options, work);
    }
    const { DEFERRED, IMMEDIATE } = Transaction.TYPES;
    const type = options.type ?? this._type ?? (options.readOnly === true ? DEFERRED : IMMEDIATE);
    const given = { ...options, type };
    // Inside the work of a transaction that holds the lock, waiting for it would never end: SQLite
    // refuses this one after the busy timeout.
    if (type === DEFERRED || this._inside.getStore()?.isHeld === true) {
      return own(given, work);
    }
    const free = await this._take();
    if (work === undefined) {
      try {
        return this._ending((await own(given)) as Transaction, free);
      } catch (e) {
        free();
        throw e;
      }
    }
    const held = { isHeld: true };
    try {
      return await this._inside.run(held, () => own(given, work));
    } finally {
      // Work it started and left running waits in the queue from now on.
      held.isHeld = false;
      free();
    }
  }

  /** A transaction the application ends itself: its commit or rollback lets the next one start. */
  private _ending(transaction: Transaction, free: () => void): Transaction {
    for (const key of ['commit', 'rollback'] as const) {
      const end = transaction[key].bind(transaction);
      transaction[key] = async () => {
        try {
          await end();
        } finally {
          free();
        }
      };
    }
    return transaction;
  }

  /** Waits for the transactions before, at most `_waitMs`; the function lets the next one start. */
  private async _take(): Promise<() => void> {
    let free: () => void = () => undefined;
    const next = new Promise<void>((resolve) => {
      free = resolve;
    });
    const previous = this._tail;
    this._tail = previous.then(() => next);
    if (this._waitMs === 0) {
      await previous;
      return free;
    }
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this._waitMs);
    });
    await Promise.race([previous, limit]);
    clearTimeout(timer);
    return free;
  }
}
