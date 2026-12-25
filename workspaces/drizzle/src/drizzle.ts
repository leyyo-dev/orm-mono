import { DeveloperError } from '@leyyo/core';
import type { DisplayLookup } from '@leyyo/entity-types';
import {
  createOrmOpening,
  createOrmPool,
  type OrmIdType,
  OrmListing,
  type OrmListingModel,
  type OrmPage,
  type OrmLookupRequest,
  type OrmPool,
  ormSearchEngines,
  type OrmSearchRef,
  OrmSetup,
  ormPgSilence,
  ormMysqlSilence,
  ormShare,
  type OrmSqlDriver,
  ormSqlType,
  type OrmSqlTypeAsker,
  ormErrorMapper,
  ormJoin,
} from '@leyyo/orm';
import type { SearchRequest } from '@leyyo/search';
import { sqls, type SqlBase } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { SqlMysql, SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import {
  asc,
  getTableColumns,
  inArray,
  TransactionRollbackError,
  type DrizzleConfig,
  type SQL,
  type Table,
} from 'drizzle-orm';
import { drizzle as mysqlDrizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { drizzle as pgDrizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as sqliteDrizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import type { SQLiteTransactionConfig } from 'drizzle-orm/sqlite-core';
import { SqliteHold } from './sqlite-hold.ts';

/** The database types a Drizzle instance runs on, with the options of their SQL driver. */
export interface OrmDrizzleTypes {
  postgres: SqlPostgresOptions;
  mysql: SqlMysqlOptions;
  sqlite: SqlSqliteOptions;
}

/** The Drizzle database of each type, typed by the schema. */
export interface OrmDrizzleDatabases<S extends OrmDrizzleSchema> {
  postgres: NodePgDatabase<S>;
  mysql: MySql2Database<S>;
  sqlite: SqliteRemoteDatabase<S>;
}

/** A database type of `OrmDrizzleTypes`. */
export type OrmDrizzleType = Extract<keyof OrmDrizzleTypes, string>;

/** The schema of an instance: the tables and relations of the application, by name. */
export type OrmDrizzleSchema = Record<string, unknown>;

/** What `.native(...)` takes: Drizzle's own options (`logger`, `casing`, ...), without `schema`. */
export type OrmDrizzleNative = Omit<DrizzleConfig, 'schema'>;

/**
 * The listing of a table of the schema, keyed by its name there (`notes`): its lookup and its
 * search fields. `id` is the column of its id (`id` by default) and `idType` the type of it
 * (`number` for an integer id; `string` by default).
 */
export interface OrmDrizzleListing extends Omit<OrmListingModel, 'name'> {
  readonly id?: string;
  readonly idType?: Exclude<OrmIdType, 'uuid' | 'object-id'>;
}

/** The calls of a Drizzle database the listing makes, the same on every type. */
interface ListingDatabase {
  select(): {
    from(table: Table): {
      where(condition: SQL): Promise<DrizzleRow[]>;
      orderBy(order: SQL): {
        limit(limit: number): { offset(offset: number): Promise<DrizzleRow[]> };
      };
    };
  };
  $count(table: Table): Promise<number>;
}

/** A row of a table, as the listing reads it. */
type DrizzleRow = Record<string, unknown>;

/** A database type: its SQL driver package and how Drizzle runs on a connection of it. */
interface OrmDrizzleTypeEntry {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmSqlDriver<SqlBase>>;
  /** Drizzle on the connection's own client; it never closes it. */
  readonly databaseOf: (database: SqlBase, config: DrizzleConfig<OrmDrizzleSchema>) => unknown;
}

/** What Drizzle's SQLite proxy calls for every statement. */
type SqliteProxy = (
  text: string,
  params: unknown[],
  method: 'run' | 'all' | 'values' | 'get',
) => Promise<{ rows: unknown[] }>;

/** Prepares and runs a statement of the proxy on a `node:sqlite` database, rows as arrays. */
function sqliteRun(
  database: DatabaseSync,
  text: string,
  params: unknown[],
  method: 'run' | 'all' | 'values' | 'get',
): { rows: unknown[] } {
  const statement = database.prepare(text);
  const args = params as SQLInputValue[];
  if (method === 'run') {
    statement.run(...args);
    return { rows: [] };
  }
  statement.setReturnArrays(true);
  if (method === 'get') {
    return { rows: (statement.get(...args) as unknown[] | undefined) ?? [] };
  }
  return { rows: statement.all(...args) };
}

/**
 * Drizzle's SQLite proxy over a leyyo SQLite connection: each statement is prepared and run on its
 * `node:sqlite` database while the statement holds the connection (`SqliteHold`), rows as arrays,
 * as the proxy takes them. Inside an open transaction of the leyyo connection (`@Transactional`,
 * `database.transaction(...)`), which holds the one connection itself, the statement runs on it at
 * once and so in that transaction.
 */
function sqliteProxyOf(database: SqlBase, hold: SqliteHold): SqliteProxy {
  return async (text, params, method) => {
    const active = database.activeNative() as DatabaseSync | undefined;
    return active === undefined
      ? hold.run((native) => sqliteRun(native, text, params, method))
      : sqliteRun(active, text, params, method);
  };
}

/** The work of a Drizzle transaction, whatever the dialect. */
type TransactionWork = (tx: unknown) => Promise<unknown>;

/** A Drizzle database as the joining reads it: its `transaction`. */
interface Transacting {
  transaction: (work: TransactionWork, options?: unknown) => Promise<unknown>;
}

/**
 * Makes `db.transaction` join an open transaction of the leyyo connection (`@Transactional`,
 * `database.transaction(...)`): a transaction cannot begin inside one, and a `commit` of Drizzle
 * would end the leyyo one, so the work runs in a savepoint of it (`database.savepoint`), as
 * Drizzle's own nested transactions do. A throw (or `tx.rollback()`) undoes only the work's
 * statements; the isolation and access mode stay those of the open transaction. Outside one,
 * Drizzle's own transaction runs through `own`.
 */
function joinTransactions<D extends object>(
  database: SqlBase,
  db: D,
  own: (run: (options: unknown) => Promise<unknown>, options: unknown) => Promise<unknown> = (
    run,
    options,
  ) => run(options),
): D {
  const target = db as unknown as Transacting;
  const transaction = target.transaction.bind(db);
  // The database itself as the work's `tx`: its statements join the open transaction anyway, and
  // its `transaction` is a further savepoint.
  const tx: unknown = Object.create(db, {
    rollback: {
      value: (): never => {
        throw new TransactionRollbackError();
      },
    },
  });
  target.transaction = (work, options) =>
    database.activeTransaction() === undefined
      ? own((given) => transaction(work, given), options)
      : database.savepoint(() => work(tx));
  return db;
}

/**
 * Drizzle on a leyyo SQLite connection. The proxy sends `begin`, the work's statements and
 * `commit` as separate statements, so a transaction holds the connection from `begin` to its end:
 * the statements of other requests wait instead of running inside it (and being rolled back with
 * it), and a second transaction waits instead of failing to begin.
 *
 * A transaction starts as those of `@leyyo/sql-sqlite`, with the write lock (`begin immediate`),
 * so a write after a read never fails at once for another process that writes the file; Drizzle's
 * own `behavior` wins (`deferred` for one that only reads).
 */
function sqliteDatabaseOf(
  database: SqlBase,
  config: DrizzleConfig<OrmDrizzleSchema>,
): SqliteRemoteDatabase<OrmDrizzleSchema> {
  const hold = SqliteHold.of(database as unknown as Parameters<typeof SqliteHold.of>[0]);
  return joinTransactions(
    database,
    sqliteDrizzle(sqliteProxyOf(database, hold), config),
    (run, options) => {
      const { behavior = 'immediate' } = (options ?? {}) as SQLiteTransactionConfig;
      return hold.run(() => run({ behavior }));
    },
  );
}

/**
 * The pool of a leyyo connection as Drizzle takes it (`ormJoin.routed`): a statement runs on the
 * client that holds the open transaction of the running call (`database.activeNative()`, read at
 * every statement), and on the pool outside one. So the one Drizzle instance of `native` follows
 * the transaction of each call, also when the application kept a reference to it.
 */
function pooledOf(database: SqlBase, run: readonly string[], take: string): never {
  return ormJoin.routed(database, database.native as object, {
    run,
    take: { [take]: undefined },
  }) as never;
}

/** The error classes of `@leyyo/sql` the errors of the ORM map to. */
const SQL_ERRORS = ormErrorMapper.sqlClassesOf(leyyoSql);

/** The adapter's errors about its database types, for `ormSqlType`. */
const SQL_TYPE: OrmSqlTypeAsker = {
  unknownType: (type, known) =>
    new DeveloperError(
      'leyyo.orm.drizzle.unknown-type',
      `No Drizzle database type "${type}"; known: ${known.join(', ')}`,
      {
        type,
        known,
        hint: 'Each type maps to a SQL driver of leyyo and a Drizzle dialect; only the listed types have one.',
        fix: `Use one of the known types: OrmDrizzle.create().configure('${known[0] ?? 'postgres'}').schema(schema).`,
      },
    ),
  missingDriver: (name, type, packageName, reason) =>
    new DeveloperError(
      'leyyo.orm.drizzle.missing-driver',
      `The Drizzle type ${type} needs ${packageName}; install it`,
      {
        name,
        type,
        packageName,
        reason,
        hint: 'The instance opens or shares its connection through the SQL driver of its type, an optional peer installed by the application.',
        fix: `npm install ${packageName}, or configure the instance with a type whose driver is installed.\nIf it is installed, the reason param says why it did not load.`,
      },
    ),
};

const TYPES: Readonly<Record<OrmDrizzleType, OrmDrizzleTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    // pg's pool: `query` runs a statement, `connect` takes a client (Drizzle's own transactions).
    databaseOf: (database, config) => {
      ormPgSilence.watchPool(database.native as object);
      return joinTransactions(
        database,
        pgDrizzle(pooledOf(database, ['query'], 'connect'), config),
      );
    },
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    // The promise pool of the leyyo driver; Drizzle needs the mode for its relational queries.
    // `query` and `execute` run a statement, `getConnection` takes a connection (Drizzle's own
    // transactions and its iterators).
    databaseOf: (database, config) => {
      const mysql = database as SqlMysql;
      // Older versions take no time and stop the thread without a look.
      const killer: { killQuery(threadId: number, ranMs: number): Promise<void> } = mysql;
      const statementTimeoutMs = mysql.$leyyo.statementTimeoutMs();
      const limitMs = ormSqlType.queryTimeoutOf({ statementTimeoutMs }).query_timeout ?? 0;
      ormMysqlSilence.watchPool(mysql.native, {
        limitMs,
        errorOf: () =>
          new leyyoSql.SqlTimeoutError({
            connection: mysql.name,
            driver: 'mysql',
            op: 'execute',
            timeoutMs: limitMs,
          }),
        onEnded: (threadId, ranMs) => {
          if (threadId !== undefined) {
            void killer.killQuery(threadId, ranMs);
          }
        },
      });
      return joinTransactions(
        database,
        mysqlDrizzle(pooledOf(database, ['query', 'execute'], 'getConnection'), {
          ...config,
          mode: 'default',
        }),
      );
    },
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    // Drizzle has no `node:sqlite` driver; its SQLite proxy runs on the leyyo driver's database.
    databaseOf: sqliteDatabaseOf,
  },
};

/** What the setup gives the instance. */
interface OrmDrizzleGiven {
  readonly type: OrmDrizzleType;
  readonly entry: OrmDrizzleTypeEntry;
  readonly options: object | undefined;
  readonly schema: OrmDrizzleSchema;
  readonly native: OrmDrizzleNative;
  readonly listings: Readonly<Record<string, OrmDrizzleListing>>;
  readonly search: OrmSearchRef | undefined;
}

/** The Drizzle instances of the process: `drizzles.get('reports')`. */
export const drizzles: OrmPool<OrmDrizzle> = createOrmPool<OrmDrizzle>('drizzle');

/**
 * The setup of a Drizzle instance: `.configure(type, options?)` and `.schema(...)` (required),
 * `.native(...)`, `.listings(...)` and `.search(...)` (optional), `.attach()`. Each method is
 * called at most once; a setup is attached once, and one left without `.attach()` is attached at the start.
 */
export class OrmDrizzleSetup<
  S extends OrmDrizzleSchema = OrmDrizzleSchema,
  T extends OrmDrizzleType = 'postgres',
> extends OrmSetup<OrmDrizzle> {
  private _given:
    { type: OrmDrizzleType; entry: OrmDrizzleTypeEntry; options: object | undefined } | undefined;
  private _schema: S | undefined;
  private _native: OrmDrizzleNative | undefined;
  private _listings: Readonly<Record<string, OrmDrizzleListing>> | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(drizzles, name);
  }

  /**
   * The database type and the options of its SQL driver. Without options the driver's config is
   * read at bootstrap (`.configure('postgres')` reads `SQL_POSTGRES_*`, an instance named
   * `reports` `SQL_POSTGRES_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.drizzle.unknown-type`, `leyyo.orm.repeated-option`,
   * `leyyo.orm.attached`.
   */
  configure<K extends OrmDrizzleType>(
    type: K,
    options?: OrmDrizzleTypes[K],
  ): OrmDrizzleSetup<S, K> {
    this.assertOpen();
    this.assertOnce(this._given, 'configure');
    const entry = ormSqlType.entryOf(TYPES, type, SQL_TYPE);
    this._given = { type, entry, options };
    return this as unknown as OrmDrizzleSetup<S, K>;
  }

  /**
   * The schema of the application, as Drizzle takes it: `.schema({ notes, authors,
   * notesRelations })`; the instance's `native` is typed by it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  schema<K extends OrmDrizzleSchema>(schema: K): OrmDrizzleSetup<K, T> {
    this.assertOpen();
    this.assertOnce(this._schema, 'schema');
    const self = this as unknown as OrmDrizzleSetup<K, T>;
    self._schema = schema;
    return self;
  }

  /**
   * Drizzle's own options (`logger`, `casing`, ...).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  native(options: OrmDrizzleNative): this {
    this.assertOpen();
    this.assertOnce(this._native, 'native');
    this._native = options;
    return this;
  }

  /**
   * The lookups and search fields of the tables, keyed by their name in the schema:
   * `.listings({ notes: { lookup: { name: 'title' }, search: { title: 'high' }, idType: 'number' } })`.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  listings(listings: Readonly<Record<string, OrmDrizzleListing>>): this {
    this.assertOpen();
    this.assertOnce(this._listings, 'listings');
    this._listings = listings;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the tables of `.listings(...)` with search fields are indexed
   * in: its name in `searches` or the engine. Drizzle has no hooks: the application tells the
   * instance what it wrote (`written`, `removed`), or calls `reindex`.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  search(engine: OrmSearchRef = 'main'): this {
    this.assertOpen();
    this.assertOnce(this._search, 'search');
    this._search = engine;
    return this;
  }

  /**
   * Creates the instance and adds it to the pool; its connection is opened or shared at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options` without `.configure(...)`
   * or `.schema(...)`, `leyyo.orm.attached`, `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`.
   */
  attach(): OrmDrizzle<S, T> {
    this.assertOpen();
    const given = this.assertGiven(this._given, 'configure');
    const schema = this.assertGiven(this._schema, 'schema');
    return this.finish(
      () =>
        new OrmDrizzle(this.name, {
          ...given,
          schema,
          native: this._native ?? {},
          listings: this._listings ?? {},
          search: this._search,
        }),
    ) as unknown as OrmDrizzle<S, T>;
  }
}

/**
 * Drizzle on a SQL database of a type: `OrmDrizzle.create().configure('postgres').schema(schema)
 * .attach()`. At bootstrap it opens a connection of the type's SQL driver, or shares an attached
 * one with the same parameters; Drizzle runs on that connection's pool.
 */
export class OrmDrizzle<
  S extends OrmDrizzleSchema = OrmDrizzleSchema,
  T extends OrmDrizzleType = 'postgres',
> {
  /** The name of the instance, unique among the Drizzle instances of the process. */
  readonly name: string;
  /** The database type, e.g. `postgres`. */
  readonly type: OrmDrizzleType;
  private readonly _given: OrmDrizzleGiven;
  private _database: SqlBase | undefined;
  private _isOwned = false;
  private _native: OrmDrizzleDatabases<S>[T] | undefined;
  private readonly _listings = new Map<string, OrmListing<DrizzleRow>>();
  private readonly _opening = createOrmOpening();

  /** The setup of a Drizzle instance. */
  static create(name?: string): OrmDrizzleSetup {
    return new OrmDrizzleSetup(name);
  }

  /** Created by `OrmDrizzleSetup.attach()`; never call it yourself. */
  constructor(name: string, given: OrmDrizzleGiven) {
    this.name = name;
    this.type = given.type;
    this._given = given;
  }

  /**
   * The SQL connection of the instance: its own, or the attached one it shares.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get database(): SqlBase {
    if (this._database === undefined) {
      throw this._notResolved();
    }
    return this._database;
  }

  /** Whether the instance opened its connection itself, instead of sharing an attached one. */
  get isOwned(): boolean {
    return this._isOwned;
  }

  /**
   * The Drizzle database, typed by the schema, created on first use on the connection's pool.
   * Inside an open transaction of the connection (`@Transactional`, `database.transaction(...)`)
   * its statements run on that transaction's client and so commit and roll back with it, and its
   * `transaction` is a savepoint of it.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap, `leyyo.sql.not-open`
   * while the connection is closed.
   */
  get native(): OrmDrizzleDatabases<S>[T] {
    this._native ??= this._given.entry.databaseOf(this.database, {
      ...this._given.native,
      schema: this._given.schema,
    }) as OrmDrizzleDatabases<S>[T];
    return this._native;
  }

  /**
   * Loads the SQL driver of the type and makes the connection: an attached connection of the
   * driver with the same parameters is shared, otherwise the instance opens one of its own.
   * `OrmDrizzleHost` calls it at bootstrap, after the config is loaded.
   * @throws {DeveloperError} `leyyo.orm.drizzle.missing-driver`, `leyyo.orm.ambiguous-share`, the
   * errors of the driver's config and of its connect. A call while one runs waits for it (one
   * connection is opened); a failed one leaves nothing open.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._database !== undefined) {
      return;
    }
    await this._opening.run(() => this._open(signal));
  }

  /** Opens or shares the connection; on a failure after it opened one, it is closed again. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._database !== undefined) {
      return;
    }
    // Set again by this opening: the value of a closed instance stays readable until then.
    this._isOwned = false;
    const context = { kind: 'drizzle', name: this.name };
    const { type, entry, options } = this._given;
    const own = await ormSqlType.build(entry, { name: this.name, type, options }, SQL_TYPE);
    const shared = ormShare.find(own, sqls.list(), context);
    if (shared === undefined) {
      await this._opening.within(signal, context, {
        run: () => own.connect(signal),
        drop: () => own.close(),
      });
      this._isOwned = true;
    } else {
      await this._opening.within(signal, context, {
        run: () => ormShare.open(shared, 'sql', context),
      });
    }
    this._database = shared ?? own;
    try {
      const ref = this._given.search;
      if (ref !== undefined) {
        await this._opening.within(signal, context, {
          run: async () => {
            const engine = await ormSearchEngines.resolve(ref);
            for (const key of Object.keys(this._given.listings)) {
              await this.listing(key).attachSearch(engine);
            }
          },
        });
      }
    } catch (e) {
      await this._opening.cleaned(signal, context, () => this._forget());
      throw e;
    }
  }

  /**
   * Closes the connection the instance owns; a shared one is closed by its own lifecycle. An
   * opening that runs is waited for, then closed.
   */
  async close(): Promise<void> {
    await this._opening.settled();
    await this._forget();
  }

  /** Closes the connection the instance owns and forgets it, so a next `resolve` opens it again. */
  private async _forget(): Promise<void> {
    const database = this._isOwned ? this._database : undefined;
    this._native = undefined;
    this._database = undefined;
    await database?.close();
  }

  /**
   * The listing of a table of `.listings(...)`, by its name in the schema: its lookups and its
   * search index.
   * @throws {DeveloperError} `leyyo.orm.drizzle.unknown-listing`, `leyyo.orm.drizzle.unknown-table`,
   * and the errors of `OrmListing`.
   */
  listing(key: string): OrmListing<DrizzleRow> {
    let listing = this._listings.get(key);
    if (listing === undefined) {
      const spec = this._given.listings[key];
      if (spec === undefined) {
        throw new DeveloperError(
          'leyyo.orm.drizzle.unknown-listing',
          `The table ${key} of the Drizzle instance "${this.name}" has no listing; give it with .listings(...)`,
          {
            name: this.name,
            table: key,
            known: Object.keys(this._given.listings),
            hint: 'Drizzle tables carry no lookup or search metadata, so only the tables given in .listings(...) have lookups and search.',
            fix: `Add the table to the setup: .listings({ ${key}: { lookup: { name: 'title' }, search: { title: 'high' } } }), or use one of the listed tables.`,
          },
        );
      }
      const table = this._table(key);
      const idField = spec.id ?? 'id';
      const column = getTableColumns(table)[idField];
      if (column === undefined) {
        throw new DeveloperError(
          'leyyo.orm.drizzle.unknown-table',
          `The table ${key} of the Drizzle instance "${this.name}" has no column ${idField}`,
          {
            name: this.name,
            table: key,
            column: idField,
            hint: 'A listing reads rows by their id column: id by default, or the one its id option names.',
            fix: `Name the id column of ${key} in .listings({ ${key}: { id: 'noteId', ... } }), using the key of the column in the table.`,
          },
        );
      }
      listing = new OrmListing<DrizzleRow>(
        { ...spec, name: key },
        {
          byIds: (ids) =>
            this._reader()
              .select()
              .from(table)
              .where(
                inArray(
                  column,
                  ids.map((id) => OrmListing.idValueOf(id, spec.idType)),
                ),
              ),
          page: async (offset, limit) => {
            const reader = this._reader();
            const [rows, total] = await Promise.all([
              reader.select().from(table).orderBy(asc(column)).limit(limit).offset(offset),
              reader.$count(table),
            ]);
            return { rows: rows, total };
          },
        },
        idField,
        spec.idType ?? 'string',
      );
      this._listings.set(key, listing);
    }
    return listing;
  }

  /**
   * The error of leyyo for an error this instance's ORM threw (`ormErrorMapper.map`): a taken
   * unique key is `SqlDuplicateError` (409), a foreign key or not-null failure
   * `SqlIntegrityError`, a deadlock `SqlDeadlockError`, a lost connection `SqlUnavailableError`
   * (`SqlConstraintError` for both on an older `@leyyo/sql`); any other error is returned as it
   * is. Drizzle has no hooks and wraps every error of the driver in its own
   * `DrizzleQueryError`, so the application maps them: `throw drizzle.mapError(e)`, or in its
   * error handler.
   * `op` names the call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, SQL_ERRORS, this._database, {
      connection: this._database?.name ?? this.name,
      driver: 'drizzle',
      op,
    });
  }

  /**
   * Writes rows of a table into its index, after the application wrote them (`.returning()`
   * gives them); Drizzle has no hooks.
   */
  written(key: string, rows: readonly object[]): Promise<void> {
    return this.listing(key).indexRows(rows as DrizzleRow[]);
  }

  /** Removes ids of a table from its index, after the application deleted the rows. */
  removed(key: string, ids: readonly (string | number | bigint)[]): Promise<void> {
    return this.listing(key).removeIds(ids.map(String));
  }

  /** A page of lookups of a table (`g:pag.5.1`); a query searches its `high` and `middle` texts. */
  lookups(key: string, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(key).lookups(request);
  }

  /** The lookups of the ids of a table, in their order. */
  lookupsOf(key: string, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(key).lookupsOf(ids);
  }

  /** The rows of a table that match a search of its index. */
  search(key: string, request: SearchRequest): Promise<OrmPage<DrizzleRow>> {
    return this.listing(key).search(request);
  }

  /** Writes every row of a table into its index again; returns how many. */
  reindex(key: string): Promise<number> {
    return this.listing(key).reindex();
  }

  /** The database as the listing reads it: the same calls on every type. */
  private _reader(): ListingDatabase {
    return this.native as unknown as ListingDatabase;
  }

  /** The table of a key of the schema. */
  private _table(key: string): Table {
    const table = this._given.schema[key];
    if (table === undefined || table === null || typeof table !== 'object') {
      throw new DeveloperError(
        'leyyo.orm.drizzle.unknown-table',
        `${key} is not a table of the schema of the Drizzle instance "${this.name}"`,
        {
          name: this.name,
          table: key,
          hint: 'The keys of .listings(...) and of the listing calls are the names of the tables in the object given to .schema(...).',
          fix: `Add the table to .schema({ ${key}, ... }), or use the key the table has there.`,
        },
      );
    }
    return table as Table;
  }

  private _notResolved(): DeveloperError {
    return new DeveloperError(
      'leyyo.orm.not-resolved',
      `The connection of the Drizzle instance "${this.name}" is known once the application starts`,
      {
        kind: 'drizzle',
        name: this.name,
        hint: 'OrmDrizzleHost opens or shares the connection at bootstrap; before it, database and native have nothing to give.',
        fix: 'Read database or native in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
      },
    );
  }
}
