/** What the serial needs of a driver adapter factory of Prisma. */
interface AdapterFactory {
  connect(): Promise<object>;
}

/** What the serial needs of a transaction of the adapter: Prisma's own contract of it. */
interface AdapterTransaction {
  executeRaw(query: { sql: string; args: unknown[]; argTypes: unknown[] }): Promise<number>;
  rollback(): Promise<void>;
}

/** The members of Prisma's SQLite adapter that run statements or begin a transaction. */
const STATEMENTS: ReadonlySet<PropertyKey> = new Set(['queryRaw', 'executeRaw', 'executeScript']);

/**
 * Serializes Prisma's better-sqlite3 adapter on its one connection.
 *
 * The adapter serializes its transactions with each other, but a statement outside a transaction
 * runs at once on the same connection, so the write of another request lands inside a running
 * interactive transaction and is lost when it rolls back. With the serial a transaction holds the
 * connection from its begin to its commit or rollback, and the statements outside it wait, in
 * order; the statements of the transaction itself run on its own object, as before.
 *
 * A transaction starts with the write lock (`BEGIN IMMEDIATE`), as those of `@leyyo/sql-sqlite`:
 * SQLite refuses at once, whatever the busy timeout, a write after a read of the same transaction
 * when another process wrote in between.
 */
export class PrismaSqliteSerial {
  /** Settles when the current holder lets the connection go. */
  private _tail: Promise<void> = Promise.resolve();

  /** The factory whose adapters are serial; everything else is the factory's own. */
  static of<F extends object>(factory: F): F {
    const serial = new PrismaSqliteSerial();
    return new Proxy(factory, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (key === 'connect' && typeof value === 'function') {
          return async () => serial._adapter(await (target as unknown as AdapterFactory).connect());
        }
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }

  /** The adapter whose statements and transactions wait for the connection. */
  private _adapter(adapter: object): object {
    const take = (): Promise<() => void> => this._take();
    return new Proxy(adapter, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') {
          return value;
        }
        const method = (value as (...a: unknown[]) => Promise<unknown>).bind(target);
        if (STATEMENTS.has(key)) {
          return async (...args: unknown[]) => {
            const free = await take();
            try {
              return await method(...args);
            } finally {
              free();
            }
          };
        }
        if (key === 'startTransaction') {
          return async (...args: unknown[]) => {
            const free = await take();
            try {
              const transaction = (await method(...args)) as AdapterTransaction;
              await PrismaSqliteSerial._lock(transaction);
              return PrismaSqliteSerial._transaction(transaction, free);
            } catch (e) {
              free();
              throw e;
            }
          };
        }
        return method;
      },
    });
  }

  /**
   * Starts the transaction again with the write lock. The adapter has no option for it and always
   * runs a plain `BEGIN`, which holds nothing yet, so ending it and beginning anew loses nothing.
   */
  private static async _lock(transaction: AdapterTransaction): Promise<void> {
    try {
      for (const sql of ['COMMIT', 'BEGIN IMMEDIATE']) {
        await transaction.executeRaw({ sql, args: [], argTypes: [] });
      }
    } catch (e) {
      // No transaction is open any more; this frees the adapter's own queue.
      await transaction.rollback();
      throw e;
    }
  }

  /** The transaction whose commit or rollback lets the connection go, once. */
  private static _transaction(transaction: object, free: () => void): object {
    let isFree = false;
    const freeOnce = (): void => {
      if (!isFree) {
        isFree = true;
        free();
      }
    };
    return new Proxy(transaction, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') {
          return value;
        }
        const method = (value as (...a: unknown[]) => Promise<unknown>).bind(target);
        if (key === 'commit' || key === 'rollback') {
          return async (...args: unknown[]) => {
            try {
              return await method(...args);
            } finally {
              freeOnce();
            }
          };
        }
        return method;
      },
    });
  }

  /** Waits for the connection, in order; the function lets it go. */
  private async _take(): Promise<() => void> {
    let free: () => void = () => undefined;
    const next = new Promise<void>((resolve) => {
      free = resolve;
    });
    const previous = this._tail;
    this._tail = previous.then(() => next);
    await previous;
    return free;
  }
}
