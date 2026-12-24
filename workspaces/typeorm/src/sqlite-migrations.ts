import { type DataSource, MigrationExecutor, type Migration } from 'typeorm';

/** The options of `DataSource.runMigrations`. */
type RunOptions = Parameters<DataSource['runMigrations']>[0];

/**
 * Runs the migrations of a TypeORM data source on SQLite so that several processes can start with
 * them at once (`migrationsRun`, `runMigrations()`).
 *
 * TypeORM reads which migrations are pending before its transaction, so of two processes that start
 * together the second runs them again and fails. Here the transaction, which takes the write lock of
 * the file (`TypeormSqliteLibrary`), starts first: the second process waits for it, at most its busy
 * timeout, and then finds nothing pending. Only for the transaction mode `all`, TypeORM's default:
 * with `each` and `none` there is no one transaction to hold, and they run as TypeORM runs them.
 */
class TypeormSqliteMigrationsImpl {
  /** Replaces `runMigrations` of a data source; called before `initialize()`, which runs it. */
  attach(source: DataSource): void {
    const usual = source.runMigrations.bind(source);
    Object.defineProperty(source, 'runMigrations', {
      value: async (options?: RunOptions): Promise<Migration[]> => {
        const mode = options?.transaction ?? source.options.migrationsTransactionMode ?? 'all';
        // With nothing pending a start never waits for the lock of another process.
        const isLocked =
          source.isInitialized &&
          mode === 'all' &&
          (await new MigrationExecutor(source).getPendingMigrations()).length > 0;
        return isLocked ? this._run(source, options?.fake ?? false) : usual(options);
      },
      configurable: true,
      writable: true,
    });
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
