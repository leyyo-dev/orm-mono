import { type DataSource, MigrationExecutor, type Migration } from 'typeorm';
import { typeormMigrationsLock } from './migrations-lock.ts';

/** The options of `DataSource.runMigrations`. */
type RunOptions = Parameters<DataSource['runMigrations']>[0];

/** The part of better-sqlite3 the lock beside the file uses. */
interface LockFile {
  readonly inTransaction: boolean;
  exec(sql: string): unknown;
  close(): unknown;
}

/**
 * Runs the migrations of a TypeORM data source on SQLite so that several processes can start with
 * them at once (`migrationsRun`, `runMigrations()`).
 *
 * TypeORM reads which migrations are pending before its transaction, so of two processes that start
 * together the second runs them again and fails. Here the transaction, which takes the write lock of
 * the file (`TypeormSqliteLibrary`), starts first: the second process waits for it, at most its busy
 * timeout, and then finds nothing pending. That is the transaction mode `all`, TypeORM's default.
 * With `each` and `none` there is no one transaction to hold, so the lock is a transaction on an
 * empty database of its own beside the file (`{file}-migrations-lock`) and TypeORM runs them as
 * usual under it. The operating system frees it when the process dies; the empty file stays, since
 * removing it would give two processes a lock each.
 */
class TypeormSqliteMigrationsImpl {
  /** Replaces `runMigrations` of a data source; called before `initialize()`, which runs it. */
  attach(source: DataSource, name: string): void {
    const usual = source.runMigrations.bind(source);
    Object.defineProperty(source, 'runMigrations', {
      value: async (options?: RunOptions): Promise<Migration[]> => {
        const mode = options?.transaction ?? source.options.migrationsTransactionMode ?? 'all';
        // With nothing pending a start never waits for the lock of another process.
        const isPending =
          source.isInitialized &&
          (await new MigrationExecutor(source).getPendingMigrations()).length > 0;
        if (!isPending) {
          return usual(options);
        }
        return mode === 'all'
          ? this._run(source, options?.fake ?? false)
          : this._beside(source, name, () => usual(options));
      },
      configurable: true,
      writable: true,
    });
  }

  /** Runs `run` while the lock beside the file is held; a database in memory needs none. */
  private async _beside<T>(source: DataSource, name: string, run: () => Promise<T>): Promise<T> {
    const { database } = source.options as { readonly database: string };
    if (database === '' || database === ':memory:') {
      return run();
    }
    const { sqlite: Library } = source.driver as unknown as {
      readonly sqlite: new (file: string, options: { readonly timeout: number }) => LockFile;
    };
    // No wait inside SQLite: it would block the event loop.
    const holder = new Library(`${database}-migrations-lock`, { timeout: 0 });
    try {
      return await typeormMigrationsLock.hold(
        name,
        {
          take: () => Promise.resolve(this._take(holder)),
          free: () => {
            if (holder.inTransaction) {
              holder.exec('ROLLBACK');
            }
            return Promise.resolve();
          },
        },
        run,
      );
    } finally {
      holder.close();
    }
  }

  /** Takes the lock of the file, unless another connection has it. */
  private _take(holder: LockFile): boolean {
    try {
      holder.exec('BEGIN EXCLUSIVE');
      return true;
    } catch (e) {
      if (String((e as { code?: unknown }).code).startsWith('SQLITE_BUSY')) {
        return false;
      }
      throw e;
    }
  }

  /** Reads what is pending and runs it in one transaction that holds the write lock. */
  private async _run(source: DataSource, isFake: boolean): Promise<Migration[]> {
    const runner = source.createQueryRunner();
    try {
      // Turns the foreign keys off, which SQLite ignores inside a transaction.
      await runner.beforeMigration();
      try {
        await runner.startTransaction();
        try {
          const executor = new MigrationExecutor(source, runner);
          executor.transaction = 'all';
          executor.fake = isFake;
          const done = await executor.executePendingMigrations();
          await runner.commitTransaction();
          return done;
        } catch (e) {
          // The error of the migration matters, not one of the rollback.
          await runner.rollbackTransaction().catch(() => undefined);
          throw e;
        }
      } finally {
        await runner.afterMigration();
      }
    } finally {
      await runner.release();
    }
  }
}

/** The migrations of TypeORM on SQLite, safe for several processes. */
export const typeormSqliteMigrations = new TypeormSqliteMigrationsImpl();
