import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { OrmUnavailableError } from '@leyyo/orm';
import {
  DataSource,
  MigrationExecutor,
  type DataSourceOptions,
  type Migration,
  type QueryRunner,
} from 'typeorm';

/** The options of `DataSource.runMigrations`. */
type RunOptions = Parameters<DataSource['runMigrations']>[0];

/** How long a process waits before it asks for the lock again, and how long it asks at all. */
const ASK_AGAIN_MS = 250;
const MAX_WAIT_MS = 10 * 60 * 1000;

/** The first column of the first row. */
function firstOf(rows: unknown): unknown {
  const [row] = rows as readonly Readonly<Record<string, unknown>>[];
  return row === undefined ? undefined : Object.values(row)[0];
}

/**
 * How each server gives a lock by name, inside the open transaction: asked without waiting, so no
 * timeout of a statement cuts a wait. Those of PostgreSQL and SQL Server end with the transaction,
 * so they hold behind a pooler that shares sessions (PgBouncer); MySQL's end with the session.
 */
const LOCKS: Readonly<
  Partial<Record<string, (runner: QueryRunner, name: string) => Promise<boolean>>>
> = {
  postgres: async (runner, name) => {
    // The transaction waits, without a statement, as long as the migrations run.
    await runner.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    const key = BigInt.asIntN(64, BigInt(`0x${name.slice(-16)}`)).toString();
    const rows: unknown = await runner.query(
      'SELECT pg_try_advisory_xact_lock($1::bigint) AS taken',
      [key],
    );
    return firstOf(rows) === true;
  },
  mysql: async (runner, name) =>
    Number(firstOf(await runner.query('SELECT GET_LOCK(?, 0) AS taken', [name]))) === 1,
  mssql: async (runner, name) => {
    const rows: unknown = await runner.query(
      `DECLARE @taken int; EXEC @taken = sp_getapplock @Resource = @0, @LockMode = 'Exclusive',
       @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @taken AS taken`,
      [name],
    );
    return Number(firstOf(rows)) >= 0;
  },
};

/**
 * Runs the migrations of a TypeORM data source on PostgreSQL, MySQL and SQL Server so that several
 * processes can start with them at once (`migrationsRun`, `runMigrations()`), in every
 * `migrationsTransactionMode`.
 *
 * TypeORM takes no lock, so of two processes that start together both read the same migrations as
 * pending and run them. Here a process with something pending takes a lock of the database first and
 * lets TypeORM read what is pending again under it. The lock has a connection of its own beside the
 * pool: a pool of one connection would wait for itself.
 */
class TypeormServerMigrationsImpl {
  /** Replaces `runMigrations` of a data source; called before `initialize()`, which runs it. */
  attach(source: DataSource, name: string): void {
    const take = LOCKS[source.options.type];
    if (take === undefined) {
      return;
    }
    const usual = source.runMigrations.bind(source);
    Object.defineProperty(source, 'runMigrations', {
      value: async (options?: RunOptions): Promise<Migration[]> => {
        // With nothing pending a start opens no connection and waits for no other process.
        const isLocked =
          source.isInitialized &&
          (await new MigrationExecutor(source).getPendingMigrations()).length > 0;
        return isLocked ? this._locked(source, name, take, () => usual(options)) : usual(options);
      },
      configurable: true,
      writable: true,
    });
  }

  /** Runs `run` while the lock is held. */
  private async _locked<T>(
    source: DataSource,
    name: string,
    take: (runner: QueryRunner, name: string) => Promise<boolean>,
    run: () => Promise<T>,
  ): Promise<T> {
    const holder = new DataSource({
      ...source.options,
      entities: [],
      migrations: [],
      subscribers: [],
      cache: false,
      dropSchema: false,
      migrationsRun: false,
      synchronize: false,
      poolSize: 1,
    } as DataSourceOptions);
    await holder.initialize();
    try {
      const runner = holder.createQueryRunner();
      const key = this._keyOf(source);
      const until = Date.now() + MAX_WAIT_MS;
      for (;;) {
        await runner.startTransaction();
        try {
          if (await take(runner, key)) {
            return await run();
          }
        } finally {
          // SQL Server's pool closes only after its transactions ended. A lost connection has none.
          await runner.rollbackTransaction().catch(() => undefined);
        }
        if (Date.now() > until) {
          throw new OrmUnavailableError({ kind: 'typeorm', name, op: 'migrations-lock' });
        }
        await sleep(ASK_AGAIN_MS);
      }
    } finally {
      // Closes the session, and with it the lock of MySQL.
      await holder.destroy();
    }
  }

  /** The name of the lock: one per table of migrations, at most 64 characters (MySQL). */
  private _keyOf(source: DataSource): string {
    const { database, schema, migrationsTableName } = source.options as {
      readonly database?: unknown;
      readonly schema?: string;
      readonly migrationsTableName?: string;
    };
    const path = JSON.stringify([database, schema, migrationsTableName ?? 'migrations']);
    return `leyyo-${createHash('sha256').update(path).digest('hex').slice(0, 48)}`;
  }
}

/** The migrations of TypeORM on the database servers, safe for several processes. */
export const typeormServerMigrations = new TypeormServerMigrationsImpl();
