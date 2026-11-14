import { DeveloperError } from '@leyyo/core';
import type { Pair } from '@leyyo/entity-types';
import {
  createOrmPool,
  OrmListing,
  ormSearchEngines,
  OrmSetup,
  ormShare,
  type OrmListingModel,
  type OrmPage,
  type OrmPairRequest,
  type OrmPool,
  type OrmSearchRef,
  type OrmIdType,
} from '@leyyo/orm';
import type { SearchRequest } from '@leyyo/search';
import { sqls, type SqlBase } from '@leyyo/sql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import {
  asc,
  getTableColumns,
  inArray,
  type DrizzleConfig,
  type SQL,
  type Table,
} from 'drizzle-orm';
import { drizzle as mysqlDrizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { drizzle as pgDrizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as sqliteDrizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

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
 * The listing of a table of the schema, keyed by its name there (`notes`): its pair and its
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

/** What the adapter needs of a SQL driver of a type. */
interface OrmDrizzleDriver {
  create(name: string): {
    configure(value: object | string): { readonly $leyyo: { build(): SqlBase } };
  };
}

/** A database type: its SQL driver package and how Drizzle runs on a connection of it. */
interface OrmDrizzleTypeEntry {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmDrizzleDriver>;
  /** Drizzle on the connection's own client; it never closes it. */
  readonly databaseOf: (database: SqlBase, config: DrizzleConfig<OrmDrizzleSchema>) => unknown;
}

/**
 * Drizzle's SQLite proxy over a `node:sqlite` database: each statement is prepared and run there,
 * rows as arrays, as the proxy takes them.
 */
function sqliteProxyOf(
  database: DatabaseSync,
): (
  sql: string,
  params: unknown[],
  method: 'run' | 'all' | 'values' | 'get',
) => Promise<{ rows: unknown[] }> {
  return (sql, params, method) => {
    const statement = database.prepare(sql);
    const args = params as SQLInputValue[];
    if (method === 'run') {
      statement.run(...args);
      return Promise.resolve({ rows: [] });
    }
    statement.setReturnArrays(true);
    if (method === 'get') {
      return Promise.resolve({ rows: (statement.get(...args) as unknown[] | undefined) ?? [] });
    }
    return Promise.resolve({ rows: statement.all(...args) });
  };
}

const TYPES: Readonly<Record<OrmDrizzleType, OrmDrizzleTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    databaseOf: (database, config) => pgDrizzle(database.native as never, config),
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    // The promise pool of the leyyo driver; Drizzle needs the mode for its relational queries.
    databaseOf: (database, config) =>
      mysqlDrizzle(database.native as never, {
        ...config,
        mode: 'default',
      }),
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    // Drizzle has no `node:sqlite` driver; its SQLite proxy runs on the leyyo driver's database.
    databaseOf: (database, config) =>
      sqliteDrizzle(sqliteProxyOf(database.native as DatabaseSync), config),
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
    const entry = (TYPES as Readonly<Record<string, OrmDrizzleTypeEntry | undefined>>)[type];
    if (entry === undefined) {
      throw new DeveloperError(
        'leyyo.orm.drizzle.unknown-type',
        `No Drizzle database type "${type}"; known: ${Object.keys(TYPES).join(', ')}`,
        {
          type,
          known: Object.keys(TYPES),
          hint: 'Each type maps to a SQL driver of leyyo and a Drizzle dialect; only the listed types have one.',
          fix: `Use one of the known types: OrmDrizzle.create().configure('${Object.keys(TYPES)[0] ?? 'postgres'}').schema(schema).`,
        },
      );
    }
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
   * The pairs and search fields of the tables, keyed by their name in the schema:
   * `.listings({ notes: { pair: { name: 'title' }, search: { title: 'high' }, idType: 'number' } })`.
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
   * errors of the driver's config and of its connect.
   */
  async resolve(): Promise<void> {
    if (this._database !== undefined) {
      return;
    }
    const { type, entry, options } = this._given;
    let driver: OrmDrizzleDriver;
    try {
      driver = await entry.load();
    } catch (e) {
      throw new DeveloperError(
        'leyyo.orm.drizzle.missing-driver',
        `The Drizzle type ${type} needs ${entry.packageName}; install it`,
        {
          name: this.name,
          type,
          packageName: entry.packageName,
          reason: e instanceof Error ? e.message : String(e),
          hint: 'The instance opens or shares its connection through the SQL driver of its type, an optional peer installed by the application.',
          fix: `npm install ${entry.packageName}, or configure the instance with a type whose driver is installed.`,
        },
      );
    }
    const own = driver
      .create(this.name)
      .configure(options ?? entry.config)
      .$leyyo.build();
    const shared = ormShare.find(own, sqls.list(), { kind: 'drizzle', name: this.name });
    if (shared === undefined) {
      await own.connect();
      this._isOwned = true;
    }
    this._database = shared ?? own;
    const ref = this._given.search;
    if (ref !== undefined) {
      const engine = await ormSearchEngines.resolve(ref);
      for (const key of Object.keys(this._given.listings)) {
        await this.listing(key).attachSearch(engine);
      }
    }
  }

  /** Closes the connection the instance owns; a shared one is closed by its own lifecycle. */
  async close(): Promise<void> {
    this._native = undefined;
    if (this._isOwned) {
      await this._database?.close();
    }
  }

  /**
   * The listing of a table of `.listings(...)`, by its name in the schema: its pairs and its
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
            hint: 'Drizzle tables carry no pair or search metadata, so only the tables given in .listings(...) have pairs and search.',
            fix: `Add the table to the setup: .listings({ ${key}: { pair: { name: 'title' }, search: { title: 'high' } } }), or use one of the listed tables.`,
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

  /** A page of pairs of a table (`g:pag.5.1`); a query searches its `high` and `middle` texts. */
  pairs(key: string, request?: OrmPairRequest): Promise<OrmPage<Pair>> {
    return this.listing(key).pairs(request);
  }

  /** The pairs of the ids of a table, in their order. */
  pairsOf(key: string, ids: readonly string[]): Promise<Pair[]> {
    return this.listing(key).pairsOf(ids);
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
