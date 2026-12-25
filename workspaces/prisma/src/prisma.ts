import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { BaseError, DeveloperError } from '@leyyo/core';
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
  ormShare,
  type OrmSqlDriver,
  ormSqlType,
  type OrmSqlTypeAsker,
  ormErrorMapper,
} from '@leyyo/orm';
import type { SearchRequest } from '@leyyo/search';
import { sqls, type SqlBase } from '@leyyo/sql';
import type { SqlServerOptions } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import type { SqlMssqlOptions } from '@leyyo/sql-mssql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaMssql } from '@prisma/adapter-mssql';
import { ormPrismaMetrics } from './metrics.ts';
import { PrismaPg } from '@prisma/adapter-pg';
import { ormPrismaPgJoin } from './pg-join.ts';
import { PrismaSqliteSerial } from './sqlite-serial.ts';

/** The database types a Prisma instance runs on, with the options of their SQL driver. */
export interface OrmPrismaTypes {
  postgres: SqlPostgresOptions;
  mysql: SqlMysqlOptions;
  mssql: SqlMssqlOptions;
  sqlite: SqlSqliteOptions;
}

/** A driver adapter of Prisma, one per database type. */
export type OrmPrismaAdapter = PrismaPg | PrismaMariaDb | PrismaMssql | PrismaBetterSqlite3;

/** A database type of `OrmPrismaTypes`. */
export type OrmPrismaType = Extract<keyof OrmPrismaTypes, string>;

/** What the adapter gives the client class of the application: the driver adapter of Prisma. */
export interface OrmPrismaClientOptions {
  readonly adapter: OrmPrismaAdapter;
}

/** What the adapter calls on a client: Prisma's own methods. */
export interface OrmPrismaClientLike {
  $disconnect(): Promise<void>;
  $queryRawUnsafe(query: string): Promise<unknown>;
  /** Prisma's client extensions; the adapter adds a query hook that measures the operations. */
  readonly $extends: unknown;
}

/**
 * The client class Prisma generated for the application (`import { PrismaClient } from
 * './generated/prisma/client.ts'`).
 */
export type OrmPrismaClientClass<C extends OrmPrismaClientLike> = new (
  options: OrmPrismaClientOptions,
) => C;

/**
 * What `.native(...)` takes: the options of the client (`log`, `errorFormat`,
 * `transactionOptions`, `omit`, ...), without the driver adapter, which the connection owns.
 */
export type OrmPrismaNative = Readonly<Record<string, unknown>> & { readonly adapter?: never };

/**
 * A database type: its SQL driver package and how Prisma's adapter is made. `adapterOf` runs on the
 * pool of a connection of the leyyo driver (shared or opened by the instance); `adapterFrom` opens a
 * pool of its own from the driver's settings, when Prisma's adapter takes no outside pool of the
 * leyyo driver's library.
 */
type OrmPrismaTypeEntry = {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmSqlDriver<SqlBase>>;
  /**
   * Holds the file of the database while the instance has it open, for a type whose library brings a
   * SQLite of its own (`sqliteFiles` of `@leyyo/sql-sqlite`); `owner` names the instance.
   * @throws {DeveloperError} `leyyo.sql.sqlite.second-library`,
   * `leyyo.sql.sqlite.second-library-refused`.
   */
  readonly holdOf?: (owner: string, settings: object) => Promise<() => void>;
} & (
  | { readonly adapterOf: (database: SqlBase) => OrmPrismaAdapter; readonly adapterFrom?: never }
  | { readonly adapterFrom: (settings: object) => OrmPrismaAdapter; readonly adapterOf?: never }
);

/** The error classes of `@leyyo/sql` the errors of the ORM map to. */
const SQL_ERRORS = ormErrorMapper.sqlClassesOf(leyyoSql);

/** The adapter's errors about its database types, for `ormSqlType`. */
const SQL_TYPE: OrmSqlTypeAsker = {
  unknownType: (type, known) =>
    new DeveloperError(
      'leyyo.orm.prisma.unknown-type',
      `No Prisma database type "${type}"; known: ${known.join(', ')}`,
      {
        type,
        known,
        hint: 'Each type maps to a SQL driver of leyyo and a Prisma driver adapter; only the listed types have one.',
        fix: `Use one of the known types: OrmPrisma.create().configure('${known[0] ?? 'postgres'}').client(PrismaClient).`,
      },
    ),
  missingDriver: (name, type, packageName, reason) =>
    new DeveloperError(
      'leyyo.orm.prisma.missing-driver',
      `The Prisma type ${type} needs ${packageName}; install it`,
      {
        name,
        type,
        packageName,
        reason,
        hint: 'The instance takes its connection settings or pool from the SQL driver of its type, an optional peer installed by the application.',
        fix: `npm install ${packageName}, or configure the instance with a type whose driver is installed.\nIf it is installed, the reason param says why it did not load.`,
      },
    ),
};

const TYPES: Readonly<Record<OrmPrismaType, OrmPrismaTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    // The pool stays the connection's: PrismaPg never ends a pool it was given. Its statements
    // follow the open transaction of the running call (pg-join.ts).
    adapterOf: (database) => {
      ormPgSilence.watchPool(database.native as object);
      return new PrismaPg(ormPrismaPgJoin.pool(database));
    },
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    // Prisma's MySQL adapter runs on `mariadb`, not on the `mysql2` pool of the leyyo driver.
    adapterFrom: (settings) => {
      const o = settings as SqlServerOptions;
      return new PrismaMariaDb({
        host: o.host,
        ...(o.port === undefined ? {} : { port: o.port }),
        user: o.user,
        ...(o.password === undefined ? {} : { password: o.password }),
        database: o.database,
        ...(o.pool?.max === undefined ? {} : { connectionLimit: o.pool.max }),
        ...(o.connectTimeoutMs === undefined ? {} : { connectTimeout: o.connectTimeoutMs }),
        // The wait of the pool for a free connection.
        ...(o.pool?.acquireTimeoutMs === undefined
          ? {}
          : { acquireTimeout: o.pool.acquireTimeoutMs }),
        // How long a statement may stay without an answer: `mariadb` closes a connection whose
        // socket was quiet that long, an idle one of the pool too, which opens another.
        socketTimeout: ormSqlType.queryTimeoutOf(o).query_timeout ?? 0,
        // TLS with the defaults of `mariadb` (the certificate is verified); on by default off
        // loopback (common-1660).
        ...(ormSqlType.isTlsOn(o) ? { ssl: true } : {}),
        // MySQL's limit of the session (it applies to SELECT); `queryTimeout` of `mariadb` works
        // only on a MariaDB server.
        ...(o.statementTimeoutMs === undefined
          ? {}
          : {
              sessionVariables: {
                max_execution_time: Math.max(0, Math.trunc(o.statementTimeoutMs)),
              },
            }),
      });
    },
  },
  mssql: {
    packageName: '@leyyo/sql-mssql',
    config: 'leyyo.sql.mssql.SqlMssqlConfig',
    load: async () => (await import('@leyyo/sql-mssql')).SqlMssql,
    // Prisma's SQL Server adapter makes its own `mssql` pool from a config.
    adapterFrom: (settings) => {
      const o = settings as SqlServerOptions;
      return new PrismaMssql({
        server: o.host,
        ...(o.port === undefined ? {} : { port: o.port }),
        user: o.user,
        ...(o.password === undefined ? {} : { password: o.password }),
        database: o.database,
        // Encrypted with the certificate verified, by default off loopback (common-1660); a
        // private CA goes to NODE_EXTRA_CA_CERTS. On loopback without `ssl`, plain as before.
        options: ormSqlType.mssqlOf(o).options,
        pool: {
          ...(o.pool?.max === undefined ? {} : { max: o.pool.max }),
          ...(o.pool?.min === undefined ? {} : { min: o.pool.min }),
          ...(o.pool?.acquireTimeoutMs === undefined
            ? {}
            : { acquireTimeoutMillis: o.pool.acquireTimeoutMs }),
        },
        ...(o.connectTimeoutMs === undefined ? {} : { connectionTimeout: o.connectTimeoutMs }),
        ...(o.statementTimeoutMs === undefined ? {} : { requestTimeout: o.statementTimeoutMs }),
      });
    },
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    // Prisma's SQLite adapter runs on better-sqlite3, not on the `node:sqlite` of the leyyo driver.
    adapterFrom: (settings) => {
      const o = settings as SqlSqliteOptions;
      // Statements outside a transaction wait for it (`PrismaSqliteSerial`). `timeout` is the busy
      // timeout; better-sqlite3's default is that of the leyyo driver, 5 s.
      return PrismaSqliteSerial.of(
        new PrismaBetterSqlite3({
          url: o.file,
          ...(o.isReadOnly === true ? { readonly: true } : {}),
          ...(o.busyTimeoutMs === undefined ? {} : { timeout: o.busyTimeoutMs }),
        }),
      );
    },
    holdOf: async (owner, settings) => {
      const { sqliteFiles } = await import('@leyyo/sql-sqlite');
      const o = settings as SqlSqliteOptions;
      return sqliteFiles.hold({
        owner,
        library: 'better-sqlite3',
        copy: sqliteOfPrisma(),
        // As Prisma's adapter reads it: `file:` cut off, the rest a path.
        file: o.file.replace(/^file:/, '').trim(),
        isReadOnly: o.isReadOnly ?? false,
        reason: o.secondLibrary?.reason,
      });
    },
  },
};

/** The better-sqlite3 Prisma's adapter runs on, loaded from the adapter's own place. */
function sqliteOfPrisma(): unknown {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve('@prisma/adapter-better-sqlite3'))('better-sqlite3');
}

/**
 * The listing of a Prisma model, keyed by its property on the client (`ormPrismaNote`): its lookup
 * and its search fields, since Prisma's models are not DTO classes. `id` is the field of its id
 * (`id` by default) and `idType` the type of it (`number` for an `Int` id; `string` by default).
 */
export interface OrmPrismaListing extends Omit<OrmListingModel, 'name'> {
  readonly id?: string;
  readonly idType?: Exclude<OrmIdType, 'uuid' | 'object-id'>;
}

/** A row of a Prisma model, as the listing reads it. */
type PrismaRow = Record<string, unknown>;

/** The part of a model's delegate on the client the listing uses. */
interface PrismaDelegate {
  findMany(args: object): Promise<PrismaRow[]>;
  findUnique(args: object): Promise<PrismaRow | null>;
  count(): Promise<number>;
}

/** What the setup gives the instance for its listings. */
interface OrmPrismaListings {
  readonly listings: Readonly<Record<string, OrmPrismaListing>>;
  readonly search: OrmSearchRef | undefined;
}

/** Writes whose result is the written row (or rows) of a model. */
const ROW_WRITES = ['create', 'update', 'upsert'];
const ROWS_WRITES = ['createManyAndReturn', 'updateManyAndReturn'];

/** `OrmPrismaNote` → `ormPrismaNote`, the property of a model on the client. */
const keyOf = (model: string): string => model.charAt(0).toLowerCase() + model.slice(1);

/** What `.configure(...)` was given. */
interface OrmPrismaGiven {
  readonly type: OrmPrismaType;
  readonly entry: OrmPrismaTypeEntry;
  readonly options: object | undefined;
}

/** The seconds since a `performance.now()` value. */
const seconds = (startedAt: number): number => (performance.now() - startedAt) / 1000;

/** The Prisma instances of the process: `prismas.get('reports')`. */
export const prismas: OrmPool<OrmPrisma> = createOrmPool<OrmPrisma>('prisma');

/**
 * The setup of a Prisma instance: `.configure(type, options?)` and `.client(PrismaClient)`
 * (required), `.native(...)` (optional), `.attach()`. Each method is called at most once; a setup
 * is attached once, and one left without `.attach()` is attached at the start.
 */
export class OrmPrismaSetup<
  C extends OrmPrismaClientLike = OrmPrismaClientLike,
> extends OrmSetup<OrmPrisma> {
  private _given: OrmPrismaGiven | undefined;
  private _client: OrmPrismaClientClass<C> | undefined;
  private _native: OrmPrismaNative | undefined;
  private _listings: Readonly<Record<string, OrmPrismaListing>> | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(prismas, name);
  }

  /**
   * The database type and the options of its SQL driver. Without options the driver's config is
   * read at bootstrap (`.configure('postgres')` reads `SQL_POSTGRES_*`, an instance named
   * `reports` `SQL_POSTGRES_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.prisma.unknown-type`, `leyyo.orm.repeated-option`,
   * `leyyo.orm.attached`.
   */
  configure<T extends OrmPrismaType>(type: T, options?: OrmPrismaTypes[T]): this {
    this.assertOpen();
    this.assertOnce(this._given, 'configure');
    const entry = ormSqlType.entryOf(TYPES, type, SQL_TYPE);
    this._given = { type, entry, options };
    return this;
  }

  /**
   * The client class Prisma generated for the application; the instance's `native` is one of it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  client<K extends OrmPrismaClientLike>(value: OrmPrismaClientClass<K>): OrmPrismaSetup<K> {
    this.assertOpen();
    this.assertOnce(this._client, 'client');
    const self = this as unknown as OrmPrismaSetup<K>;
    self._client = value;
    return self;
  }

  /**
   * The lookups and search fields of the models, keyed by their property on the client:
   * `.listings({ ormPrismaNote: { lookup: { name: 'title' }, search: { title: 'high' }, idType:
   * 'number' } })`. Prisma's models are not DTO classes, so the decorators of `@leyyo/orm` don't
   * reach them.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  listings(listings: Readonly<Record<string, OrmPrismaListing>>): this {
    this.assertOpen();
    this.assertOnce(this._listings, 'listings');
    this._listings = listings;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the models of `.listings(...)` with search fields are indexed
   * in: its name in `searches` or the engine. Created, updated and deleted rows are written into it
   * by the client's query hook; `lookups` and `search` read it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  search(engine: OrmSearchRef = 'main'): this {
    this.assertOpen();
    this.assertOnce(this._search, 'search');
    this._search = engine;
    return this;
  }

  /**
   * The client's own options (`log`, `errorFormat`, `transactionOptions`, ...).
   * @throws {DeveloperError} `leyyo.orm.prisma.reserved-option` for `adapter`,
   * `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  native(options: OrmPrismaNative): this {
    this.assertOpen();
    this.assertOnce(this._native, 'native');
    if ('adapter' in options) {
      throw new DeveloperError(
        'leyyo.orm.prisma.reserved-option',
        `The driver adapter of the Prisma instance "${this.name}" comes from its SQL connection`,
        {
          option: 'adapter',
          hint: "The instance builds Prisma's driver adapter itself from its type's SQL connection; a second adapter would bypass it.",
          fix: 'Remove adapter from .native(...); choose the database with .configure(type, options) instead.',
        },
      );
    }
    this._native = options;
    return this;
  }

  /**
   * Creates the instance and adds it to the pool; its connection is opened or shared at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options` without `.configure(...)`
   * or `.client(...)`, `leyyo.orm.attached`, `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`.
   */
  attach(): OrmPrisma<C> {
    this.assertOpen();
    const given = this.assertGiven(this._given, 'configure');
    const client = this.assertGiven(this._client, 'client');
    const native = this._native ?? {};
    const listings: OrmPrismaListings = { listings: this._listings ?? {}, search: this._search };
    return this.finish(
      () => new OrmPrisma(this.name, given, client, native, listings),
    ) as OrmPrisma<C>;
  }
}

/**
 * Prisma on a SQL database of a type: `OrmPrisma.create().configure('postgres')
 * .client(PrismaClient).attach()`. At bootstrap it loads the type's SQL driver and opens a
 * connection of its own with it, or shares the connection of an attached one with the same
 * parameters; the client (`native`) runs its queries on that connection's pool.
 */
export class OrmPrisma<C extends OrmPrismaClientLike = OrmPrismaClientLike> {
  /** The name of the instance, unique among the Prisma instances of the process. */
  readonly name: string;
  /** The database type, e.g. `postgres`. */
  readonly type: OrmPrismaType;
  private readonly _given: OrmPrismaGiven;
  private readonly _clientClass: OrmPrismaClientClass<C>;
  private readonly _options: OrmPrismaNative;
  private _database: SqlBase | undefined;
  private _settings: object | undefined;
  private _isOwned = false;
  private _native: C | undefined;
  private _raw: C | undefined;
  /** The index writes of the open transaction (`$transaction`), run once it commits. */
  private readonly _deferred = new AsyncLocalStorage<(() => Promise<void>)[]>();
  private readonly _listingsGiven: OrmPrismaListings;
  private readonly _listings = new Map<string, OrmListing<PrismaRow>>();
  private readonly _opening = createOrmOpening();
  /** Lets the file of a SQLite database go. */
  private _letGo: (() => void) | undefined;

  /** The setup of a Prisma instance. */
  static create(name?: string): OrmPrismaSetup {
    return new OrmPrismaSetup(name);
  }

  /** Created by `OrmPrismaSetup.attach()`; never call it yourself. */
  constructor(
    name: string,
    given: OrmPrismaGiven,
    clientClass: OrmPrismaClientClass<C>,
    options: OrmPrismaNative,
    listings: OrmPrismaListings = { listings: {}, search: undefined },
  ) {
    this.name = name;
    this.type = given.type;
    this._given = given;
    this._clientClass = clientClass;
    this._options = options;
    this._listingsGiven = listings;
    // Options given in code are checked at attach; a config section when it is read (at start).
    if (given.options !== undefined) {
      this._checkTransport(given.options);
    }
  }

  /**
   * The SQL connection of the instance: its own, or the attached one it shares; only on the types
   * whose Prisma adapter runs on the leyyo driver's pool (`postgres`).
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap,
   * `leyyo.orm.prisma.own-pool` on a type whose Prisma adapter opens its own pool.
   */
  get database(): SqlBase {
    if (this._database === undefined) {
      if (this._settings !== undefined) {
        throw new DeveloperError(
          'leyyo.orm.prisma.own-pool',
          `Prisma opens a pool of its own on the type ${this.type} of "${this.name}"; there is no leyyo SQL connection`,
          {
            name: this.name,
            type: this.type,
            hint: "Only on postgres does Prisma's adapter run on the leyyo driver's pool; on the other types it opens its own, so database has nothing to give.",
            fix: 'Run queries through native (the Prisma client), e.g. native.$queryRaw`SELECT 1`, or use the postgres type.',
          },
        );
      }
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        `The connection of the Prisma instance "${this.name}" is known once the application starts`,
        {
          kind: 'prisma',
          name: this.name,
          hint: 'OrmPrismaHost opens or shares the connection at bootstrap; before it, database and native have nothing to give.',
          fix: 'Read database or native in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
        },
      );
    }
    return this._database;
  }

  /**
   * The health check of the instance: a ping of its SQL connection, or `SELECT 1` through Prisma
   * on a type whose adapter opens its own pool.
   */
  async ping(): Promise<void> {
    if (this._database !== undefined) {
      await this._database.ping();
      return;
    }
    await this.native.$queryRawUnsafe('SELECT 1');
  }

  /** Whether the instance opened its connection itself, instead of sharing an attached one. */
  get isOwned(): boolean {
    return this._isOwned;
  }

  /**
   * The Prisma client, created on first use on the connection's pool. On `postgres`, inside an
   * open transaction of the connection (`@Transactional`, `database.transaction(...)`) its
   * statements run on that transaction's client and so commit and roll back with it, and its
   * `$transaction` is a savepoint of it.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap, `leyyo.sql.not-open`
   * while the connection is closed.
   */
  get native(): C {
    if (this._native === undefined) {
      const { entry } = this._given;
      const adapter =
        entry.adapterOf === undefined
          ? entry.adapterFrom(this._settingsOf())
          : entry.adapterOf(this.database);
      const client = new this._clientClass({ ...this._options, adapter });
      this._raw = client;
      this._native = this._measured(client);
    }
    return this._native;
  }

  /**
   * The client with a query hook that hands every operation to `ormPrismaMetrics`; the extended
   * client keeps the models and methods of the client.
   */
  private _measured(client: C): C {
    const connection = this.name;
    const written = (model: string, operation: string, args: unknown, result: unknown) =>
      this._written(model, operation, args, result);
    const mapError = (e: unknown, op: string): unknown => this.mapError(e, op);
    const deferred = this._deferred;
    const extend = client.$extends as (extension: object) => C;
    const extended = extend.call(client, {
      name: 'leyyo-metrics',
      query: {
        async $allOperations({
          model,
          operation,
          args,
          query,
        }: {
          model?: string;
          operation: string;
          args: unknown;
          query: (args: unknown) => Promise<unknown>;
        }): Promise<unknown> {
          const startedAt = performance.now();
          const label = model ?? 'raw';
          let result: unknown;
          try {
            result = await query(args);
            ormPrismaMetrics.executed(connection, label, operation, 'ok', seconds(startedAt));
          } catch (e) {
            ormPrismaMetrics.executed(connection, label, operation, 'error', seconds(startedAt));
            // A taken key is a 409 of leyyo, not Prisma's P2002 answered as a 500.
            throw mapError(e, operation);
          }
          if (model !== undefined) {
            const task = (): Promise<void> => written(model, operation, args, result);
            // Inside a transaction the row is read back and indexed after the commit: before it,
            // a read outside the transaction misses a created row, sees the old one of an update
            // and waits for the transaction's lock on SQL Server.
            const tasks = deferred.getStore();
            if (tasks === undefined) {
              await task();
            } else {
              tasks.push(task);
            }
          }
          return result;
        },
      },
    });
    return this._deferring(extended);
  }

  /**
   * The client whose `$transaction` runs the index writes of its operations once it commits, and
   * drops them when it rolls back.
   */
  private _deferring(client: C): C {
    const deferred = this._deferred;
    const transaction = (
      client as unknown as { $transaction: (...a: unknown[]) => Promise<unknown> }
    ).$transaction;
    const run = async (...args: unknown[]): Promise<unknown> => {
      const outer = deferred.getStore();
      if (outer !== undefined) {
        return transaction.apply(client, args);
      }
      const tasks: (() => Promise<void>)[] = [];
      const result = await deferred.run(tasks, () => transaction.apply(client, args));
      for (const task of tasks) {
        await task();
      }
      return result;
    };
    return new Proxy(client, {
      get(target, key) {
        if (key === '$transaction') {
          return run;
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }

  /**
   * The error of leyyo for an error this instance's ORM threw (`ormErrorMapper.map`): a taken
   * unique key is `SqlDuplicateError` (409), a foreign key or not-null failure
   * `SqlIntegrityError`, a deadlock `SqlDeadlockError`, a lost connection `SqlUnavailableError`
   * (`SqlConstraintError` for both on an older `@leyyo/sql`); any other error is returned as it
   * is. Every operation of `native` maps its errors with it already.
   * `op` names the call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, SQL_ERRORS, this._database, {
      connection: this._database?.name ?? this.name,
      driver: 'prisma',
      op,
    });
  }

  /**
   * Loads the SQL driver of the type and makes the connection: an attached connection of the
   * driver with the same parameters is shared, otherwise the instance opens one of its own.
   * `OrmPrismaHost` calls it at bootstrap, after the config is loaded.
   * @throws {DeveloperError} `leyyo.orm.prisma.missing-driver` when the driver is not installed,
   * `leyyo.orm.ambiguous-share` when several attached connections match, the errors of the
   * driver's config and of its connect. A call while one runs waits for it (one connection is
   * opened); a failed one leaves nothing open.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._database !== undefined || this._settings !== undefined) {
      return;
    }
    await this._opening.run(() => this._open(signal));
  }

  /** Makes the connection; on a failure after it opened one, it is closed again. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._database !== undefined || this._settings !== undefined) {
      return;
    }
    // Set again by this opening: the value of a closed instance stays readable until then.
    this._isOwned = false;
    const context = { kind: 'prisma', name: this.name };
    const { type, entry, options } = this._given;
    const own = await ormSqlType.build(entry, { name: this.name, type, options }, SQL_TYPE);
    if (entry.adapterFrom !== undefined) {
      // Built only to read its settings; Prisma's adapter opens the pool.
      const settings = await ormSqlType.timeoutsOf(own.$leyyo.options());
      if (options === undefined) {
        this._checkTransport(settings);
      }
      // Before the client opens the file, on its first use.
      this._letGo = await entry.holdOf?.(`the Prisma instance ${this.name}`, settings);
      this._settings = settings;
      this._isOwned = true;
    } else {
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
    }
    try {
      await this._opening.within(signal, context, {
        run: async () => {
          if (entry.adapterFrom !== undefined) {
            await this._reach();
          }
          await this._attachSearch();
        },
      });
    } catch (e) {
      await this._opening.cleaned(signal, context, () => this._forget());
      throw e;
    }
  }

  /**
   * Asks the database once: Prisma's own pools connect on their first query, so a wrong address or
   * password would show only in a request.
   * @throws {SqlUnavailableError} when it does not answer, with Prisma's error as the cause.
   */
  private async _reach(): Promise<void> {
    try {
      await this.ping();
    } catch (e) {
      const error = this.mapError(e, 'connect');
      throw error instanceof BaseError
        ? error
        : leyyoSql.SqlUnavailableError.from(error, {
            connection: this.name,
            driver: 'prisma',
            op: 'connect',
          });
    }
  }

  /**
   * The listing of a model of `.listings(...)`, by its property on the client: its lookups and its
   * search index.
   * @throws {DeveloperError} `leyyo.orm.prisma.unknown-listing`, and the errors of `OrmListing`.
   */
  listing(model: string): OrmListing<PrismaRow> {
    let listing = this._listings.get(model);
    if (listing === undefined) {
      const spec = this._listingsGiven.listings[model];
      if (spec === undefined) {
        throw new DeveloperError(
          'leyyo.orm.prisma.unknown-listing',
          `The model ${model} of the Prisma instance "${this.name}" has no listing; give it with .listings(...)`,
          {
            name: this.name,
            model,
            known: Object.keys(this._listingsGiven.listings),
            hint: 'Prisma models carry no lookup or search metadata, so only the models given in .listings(...) have lookups and search.',
            fix: `Add the model to the setup, keyed by its property on the client: .listings({ ${model}: { lookup: { name: 'title' }, search: { title: 'high' } } }).`,
          },
        );
      }
      const idField = spec.id ?? 'id';
      const delegate = (): PrismaDelegate => this._delegate(model);
      listing = new OrmListing<PrismaRow>(
        { ...spec, name: model },
        {
          byIds: (ids) =>
            delegate().findMany({
              where: { [idField]: { in: ids.map((id) => OrmListing.idValueOf(id, spec.idType)) } },
            }),
          page: async (offset, limit) => {
            const [rows, total] = await Promise.all([
              delegate().findMany({ orderBy: { [idField]: 'asc' }, skip: offset, take: limit }),
              delegate().count(),
            ]);
            return { rows, total };
          },
        },
        idField,
        spec.idType ?? 'string',
      );
      this._listings.set(model, listing);
    }
    return listing;
  }

  /** A page of lookups of a model (`g:pag.5.1`); a query searches its `high` and `middle` texts. */
  lookups(model: string, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(model).lookups(request);
  }

  /** The lookups of the ids of a model, in their order. */
  lookupsOf(model: string, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(model).lookupsOf(ids);
  }

  /** The rows of a model that match a search of its index. */
  search(model: string, request: SearchRequest): Promise<OrmPage<PrismaRow>> {
    return this.listing(model).search(request);
  }

  /** Writes every row of a model into its index again; returns how many. */
  reindex(model: string): Promise<number> {
    return this.listing(model).reindex();
  }

  /** Uses the engine of `.search(...)` for the models with search fields. */
  private async _attachSearch(): Promise<void> {
    const ref = this._listingsGiven.search;
    if (ref === undefined) {
      return;
    }
    const engine = await ormSearchEngines.resolve(ref);
    for (const model of Object.keys(this._listingsGiven.listings)) {
      await this.listing(model).attachSearch(engine);
    }
  }

  /**
   * Keeps the index of a model current after a write of the client: a created, updated or upserted
   * row is read again in full and written, a deleted one removed. Writes of many rows without
   * their rows (`createMany`, `updateMany`, `deleteMany`) are not seen; `reindex` covers them.
   */
  private async _written(
    model: string,
    operation: string,
    args: unknown,
    result: unknown,
  ): Promise<void> {
    const key = keyOf(model);
    const listing = this._listings.get(key);
    if (listing?.engine === undefined || listing.index === undefined) {
      return;
    }
    // A failure of the read or of the engine is logged, never thrown to the writer.
    await listing.keepIndexed(async () => {
      const spec = this._listingsGiven.listings[key];
      const idField = spec?.id ?? 'id';
      const idOf = (row: unknown): unknown =>
        (row as PrismaRow | null)?.[idField] ??
        (args as { where?: PrismaRow } | undefined)?.where?.[idField];
      if (ROW_WRITES.includes(operation)) {
        const id = idOf(result);
        const row =
          id === undefined
            ? null
            : await this._delegate(key).findUnique({ where: { [idField]: id } });
        if (row !== null) {
          await listing.indexRows([row]);
        }
      } else if (ROWS_WRITES.includes(operation) && Array.isArray(result)) {
        const ids = result.map((r) => idOf(r)).filter((i) => i !== undefined);
        await listing.indexRows(
          ids.length === 0
            ? []
            : await this._delegate(key).findMany({ where: { [idField]: { in: ids } } }),
        );
      } else if (operation === 'delete') {
        const id = idOf(result);
        if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') {
          await listing.removeIds([String(id)]);
        }
      }
    });
  }

  /**
   * Reports the pool Prisma's adapter opens itself (`mysql`, `mssql`) to the transport policy of
   * `@leyyo/core` (common-1660): off loopback it goes with TLS and the certificate verified unless
   * the SQL driver's options have `insecure: { reason }`. On `postgres` the adapter runs on the
   * leyyo driver's pool, which reports itself.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(settings: object): void {
    if (this._given.entry.adapterFrom === undefined) {
      return;
    }
    const prefix = `SQL_${this.type.toUpperCase()}`;
    ormSqlType.checkTransport({
      type: this.type,
      name: this.name,
      settings,
      tls:
        this.type === 'mssql'
          ? ormSqlType.mssqlOf(settings).tls
          : ormSqlType.tlsOf(ormSqlType.isTlsOn(settings)),
      setting: `${prefix}_SSL, or ${prefix}_INSECURE_REASON`,
    });
  }

  /**
   * The settings of a type whose Prisma adapter opens its own pool.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  private _settingsOf(): object {
    if (this._settings === undefined) {
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        `The connection of the Prisma instance "${this.name}" is known once the application starts`,
        {
          kind: 'prisma',
          name: this.name,
          hint: 'OrmPrismaHost opens or shares the connection at bootstrap; before it, database and native have nothing to give.',
          fix: 'Read database or native in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
        },
      );
    }
    return this._settings;
  }

  /** The delegate of a model on the client without the query hook, so reads are not indexed. */
  private _delegate(model: string): PrismaDelegate {
    // The client is made on first use.
    if (this._raw === undefined) {
      this._native ??= this.native;
    }
    const delegate = (this._raw as Record<string, unknown> | undefined)?.[model];
    if (delegate === undefined || delegate === null) {
      throw new DeveloperError(
        'leyyo.orm.prisma.unknown-model',
        `${model} is not a model of the Prisma client of "${this.name}"`,
        {
          name: this.name,
          model,
          hint: 'The keys of .listings(...) are the model properties of the generated client (prisma.note for model Note), in camelCase.',
          fix: `Use the property of the model on the client as the key in .listings(...), or run prisma generate after adding the model ${model} to the schema.`,
        },
      );
    }
    return delegate as PrismaDelegate;
  }

  /**
   * Disconnects the client and closes the connection the instance owns; a shared one is closed by
   * its own lifecycle.
   */
  async close(): Promise<void> {
    await this._opening.settled();
    await this._forget();
  }

  /**
   * Disconnects the client, closes the connection the instance owns and forgets both, so a next
   * `resolve` opens it again.
   */
  private async _forget(): Promise<void> {
    const client = this._native;
    const database = this._isOwned ? this._database : undefined;
    const letGo = this._letGo;
    this._native = undefined;
    this._raw = undefined;
    this._database = undefined;
    this._settings = undefined;
    this._letGo = undefined;
    try {
      await client?.$disconnect();
    } finally {
      letGo?.();
      await database?.close();
    }
  }
}
