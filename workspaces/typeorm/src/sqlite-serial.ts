import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from '@leyyo/core';
import type { DataSource, EntityManager, QueryRunner } from 'typeorm';
import { FQN } from './leyyo/namespace.ts';

/** The part of TypeORM's better-sqlite3 driver the serial replaces. */
interface SqliteDriver {
  createQueryRunner(mode: string): QueryRunner;
}

/** A query runner of the driver, with what the serial wraps. */
type SerialRunner = QueryRunner & {
  broadcaster: { broadcast(event: string, ...args: unknown[]): Promise<void> };
};

/** `query` of a runner, with its overloads left out: the serial passes the arguments on. */
interface RunnerQuery {
  query(...args: unknown[]): Promise<unknown>;
}

const log = logger.named(FQN.of('TypeormSqliteSerial'));

/**
 * Serializes the transactions of a TypeORM data source on its one SQLite connection.
 *
 * TypeORM's better-sqlite3 driver hands every caller the same query runner, so a write of another
 * request lands inside a running transaction (`save` sees one active and starts none) and is lost
 * when that transaction rolls back. With the serial every caller gets a query runner of its own
 * on the same connection; a transaction holds the connection from its begin to its end, and the
 * statements of the other runners wait for it, in order. Inside the work of `transaction(...)`
 * a statement of another runner runs at once, as before, so code that uses a repository there
 * instead of the transaction's manager does not wait for itself.
 */
export class TypeormSqliteSerial {
  /** Settles when the current holder lets the connection go. */
  private _tail: Promise<void> = Promise.resolve();
  /** The runner holding the connection for its transaction, and how it lets it go. */
  private _holder: { readonly runner: QueryRunner; readonly free: () => void } | undefined;
  /**
   * The work of a `transaction(...)` of the data source, with the runner of its transaction once it
   * began: the statements of other runners inside it never wait for that transaction.
   */
  private readonly _inside = new AsyncLocalStorage<{ runner?: QueryRunner }>();

  /**
   * Makes the query runners of a data source on better-sqlite3 serial; called once, right after
   * the data source is initialized.
   */
  static attach(source: DataSource): void {
    const serial = new TypeormSqliteSerial();
    const driver = source.driver as unknown as SqliteDriver;
    const shared = driver.createQueryRunner('master');
    const Runner = shared.constructor as new (driver: SqliteDriver) => QueryRunner;
    driver.createQueryRunner = () => serial._wrap(new Runner(driver));
    serial._wrapTransaction(source.manager);
  }

  /** Runs the work of `transaction(...)` of the manager inside the serial's context. */
  private _wrapTransaction(manager: EntityManager): void {
    const transaction = manager.transaction.bind(manager) as (...args: unknown[]) => unknown;
    Object.defineProperty(manager, 'transaction', {
      value: (...args: unknown[]) => this._inside.run({}, () => transaction(...args)),
      configurable: true,
      writable: true,
    });
  }

  /** Lets a statement or a transaction of `runner` hold the connection. */
  private _wrap(runner: SerialRunner): SerialRunner {
    const queries = runner as unknown as RunnerQuery;
    const query = queries.query.bind(runner);
    const startTransaction = runner.startTransaction.bind(runner);
    const commitTransaction = runner.commitTransaction.bind(runner);
    const rollbackTransaction = runner.rollbackTransaction.bind(runner);
    const release = runner.release.bind(runner);
    const broadcast = runner.broadcaster.broadcast.bind(runner.broadcaster);
    const isHolder = (): boolean => this._holder?.runner === runner;
    // The end of the transaction lets the connection go before its subscribers run.
    runner.broadcaster.broadcast = (event: string, ...args: unknown[]) => {
      if (
        (event === 'AfterTransactionCommit' || event === 'AfterTransactionRollback') &&
        !runner.isTransactionActive
      ) {
        this._free(runner);
      }
      return broadcast(event, ...args);
    };
    queries.query = async (...args: unknown[]) => {
      const holder = this._holder?.runner;
      if (
        holder !== undefined &&
        (holder === runner || this._inside.getStore()?.runner === holder)
      ) {
        return query(...args);
      }
      const free = await this._take();
      try {
        return await query(...args);
      } finally {
        free();
      }
    };
    runner.startTransaction = async (...args: Parameters<QueryRunner['startTransaction']>) => {
      if (!isHolder() && !runner.isTransactionActive) {
        const inside = this._inside.getStore();
        if (inside !== undefined && inside.runner === undefined) {
          inside.runner = runner;
        }
        const free = await this._take();
        this._holder = { runner, free };
      }
      try {
        await startTransaction(...args);
      } catch (e) {
        if (!runner.isTransactionActive) {
          this._free(runner);
        }
        throw e;
      }
    };
    runner.commitTransaction = async () => {
      try {
        await commitTransaction();
      } finally {
        if (!runner.isTransactionActive) {
          this._free(runner);
        }
      }
    };
    runner.rollbackTransaction = async () => {
      try {
        await rollbackTransaction();
      } finally {
        if (!runner.isTransactionActive) {
          this._free(runner);
        }
      }
    };
    runner.release = async () => {
      try {
        if (isHolder() && runner.isTransactionActive) {
          // Never leave the connection inside a transaction nobody ends.
          await rollbackTransaction().catch((e: unknown) => {
            log.warn('The transaction of a released SQLite query runner failed to roll back', e);
          });
        }
        await release();
      } finally {
        this._free(runner);
      }
    };
    return runner;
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

  /** Lets the connection go when `runner` holds it. */
  private _free(runner: QueryRunner): void {
    const holder = this._holder;
    if (holder?.runner === runner) {
      this._holder = undefined;
      holder.free();
    }
  }
}
