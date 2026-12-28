import { createRequire } from 'node:module';
import { DeveloperError, logger, type AnyClass, type TransportTls } from '@leyyo/core';
import type { DisplayLookup } from '@leyyo/entity-types';
import {
  createOrmOpening,
  createOrmPool,
  OrmListing,
  OrmMetricsImpl,
  type OrmPage,
  type OrmLookupRequest,
  type OrmPool,
  ormSearchEngines,
  type OrmSearchRef,
  OrmSetup,
  type OrmSqlDriver,
  ormPgSilence,
  ormMysqlSilence,
  ormOracleStall,
  ormLimitLift,
  ormSqlType,
  type OrmSqlTypeAsker,
  ormErrorMapper,
} from '@leyyo/orm';
import type { SearchRequest } from '@leyyo/search';
import type { SqlBase, SqlServerOptions } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import type { SqlMssqlOptions } from '@leyyo/sql-mssql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlOracleOptions } from '@leyyo/sql-oracle';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import {
  DataSource,
  EntitySchema,
  type DataSourceOptions,
  type EntitySchemaOptions,
  type ObjectLiteral,
  In,
  type EntitySubscriberInterface,
  type InsertEvent,
  type QueryRunner,
  type RemoveEvent,
  type Repository,
  type UpdateEvent,
} from 'typeorm';
import { typeormMeta } from './decorators.ts';
import { typeormSchemas } from './entity-schema.ts';
import { ormTypeormMetrics } from './metrics.ts';
import { typeormSqliteLibrary } from './sqlite-library.ts';
import { typeormServerMigrations } from './server-migrations.ts';
import { typeormSqliteMigrations } from './sqlite-migrations.ts';
import { TypeormSqliteSerial } from './sqlite-serial.ts';
import { FQN } from './leyyo/namespace.ts';

/** The database types a TypeORM instance runs on, with the options of their SQL driver. */
export interface OrmTypeormTypes {
  postgres: SqlPostgresOptions;
  mysql: SqlMysqlOptions;
  mssql: SqlMssqlOptions;
  oracle: SqlOracleOptions;
  sqlite: SqlSqliteOptions;
}

/** A database type of `OrmTypeormTypes`. */
export type OrmTypeormType = Extract<keyof OrmTypeormTypes, string>;

/** An entity of `.entities(...)`: a class with `@TypeormEntity`, or an `EntitySchema` by hand. */
export type OrmTypeormEntitySource = AnyClass | EntitySchema;

/**
 * What `.schema(...)` takes: called with the options of the entity schema of every class before
 * the schema is made, returning the options to use (columns TypeORM needs that `@Field` cannot
 * say, `checks`, `uniques`, ...).
 */
export type OrmTypeormSchemaHook = (
  options: EntitySchemaOptions<Record<string, unknown>>,
  cls: AnyClass,
) => EntitySchemaOptions<Record<string, unknown>>;

/**
 * What `.native(...)` takes: TypeORM's own options of the data source (`synchronize`, `logging`,
 * `migrations`, `subscribers`, `namingStrategy`, ...), without what the connection and the
 * entities own.
 */
export type OrmTypeormNative = Partial<
  Omit<
    DataSourceOptions,
    'type' | 'host' | 'port' | 'username' | 'password' | 'database' | 'entities' | 'url'
  >
>;

/** How the options of a SQL driver of a type are read and turned into a data source's. */
interface OrmTypeormTypeEntry {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmSqlDriver<SqlBase>>;
  readonly optionsOf: (settings: object, native: OrmTypeormNative) => Record<string, unknown>;
  /**
   * How the connection is protected as `optionsOf` opens it, for the transport policy of
   * `@leyyo/core` (common-1660); missing for a file (SQLite).
   */
  readonly tlsOf?: (settings: object, native: OrmTypeormNative) => TransportTls;
  /** The statement of the health check. */
  readonly pingSql: string;
  /**
   * The database library TypeORM is given (its `driver` option), when TypeORM could not load it
   * itself (the copy the leyyo driver installed and re-exports) or when it has to be wrapped;
   * `undefined` leaves TypeORM's own.
   */
  readonly libraryOf?: (settings: object, native: OrmTypeormNative) => Promise<unknown>;
  /**
   * Holds the file of the database while the instance has it open, for a type whose library brings a
   * SQLite of its own (`sqliteFiles` of `@leyyo/sql-sqlite`); `owner` names the instance.
   * @throws {DeveloperError} `leyyo.sql.sqlite.second-library`,
   * `leyyo.sql.sqlite.second-library-refused`.
   */
  readonly holdOf?: (
    owner: string,
    settings: object,
    native: OrmTypeormNative,
  ) => Promise<() => void>;
}

/** The `ssl` of `.native(...)` (PostgreSQL, MySQL). */
const sslOfNative = (native: OrmTypeormNative): unknown => (native as { ssl?: unknown }).ssl;

/** The `options` of `.native(...)` (SQL Server: tedious's own options). */
const mssqlOfNative = (
  native: OrmTypeormNative,
): { readonly trustServerCertificate?: unknown } | undefined =>
  (native as { options?: { readonly trustServerCertificate?: unknown } }).options;

/** The `extra` of `.native(...)`: options of the database library's own pool. */
const extraOf = (native: OrmTypeormNative): Readonly<Record<string, unknown>> =>
  (native as { extra?: Readonly<Record<string, unknown>> }).extra ?? {};

/** The error classes of `@leyyo/sql` the errors of the ORM map to. */
const SQL_ERRORS = ormErrorMapper.sqlClassesOf(leyyoSql);

/** The adapter's errors about its database types, for `ormSqlType`. */
const SQL_TYPE: OrmSqlTypeAsker = {
  unknownType: (type, known) =>
    new DeveloperError(
      'leyyo.orm.typeorm.unknown-type',
      `No TypeORM database type "${type}"; known: ${known.join(', ')}`,
      {
        type,
        known,
        hint: 'Each type maps to a SQL driver of leyyo and a TypeORM driver; only the listed types have one.',
        fix: `Use one of the known types: OrmTypeorm.create().configure('${known[0] ?? 'postgres'}').entities(...).`,
      },
    ),
  missingDriver: (name, type, packageName, reason) =>
    new DeveloperError(
      'leyyo.orm.typeorm.missing-driver',
      `The TypeORM type ${type} needs ${packageName}; install it`,
      {
        name,
        type,
        packageName,
        reason,
        hint: 'The instance takes its connection settings from the SQL driver of its type, an optional peer installed by the application.',
        fix: `npm install ${packageName}, or configure the instance with a type whose driver is installed.\nIf it is installed, the reason param says why it did not load.`,
      },
    ),
};

const TYPES: Readonly<Record<OrmTypeormType, OrmTypeormTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    pingSql: 'SELECT 1',
    libraryOf: (_settings, native) =>
      Promise.resolve(pgWithErrorListener(native.driver ?? requireOfTypeorm('pg'))),
    // As the leyyo driver: verified TLS by default off loopback, or the `ssl` of `.native(...)`
    // (common-1660).
    tlsOf: (settings, native) =>
      ormSqlType.sslOf(settings, sslOfNative(native), { on: true, off: false }).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      return {
        type: 'postgres',
        host: o.host,
        ...(o.port === undefined ? {} : { port: o.port }),
        username: o.user,
        ...(o.password === undefined ? {} : { password: o.password }),
        database: o.database,
        ...ormSqlType.sslOf(o, sslOfNative(native), { on: true, off: false }).options,
        ...(o.connectTimeoutMs === undefined ? {} : { connectTimeoutMS: o.connectTimeoutMs }),
        ...(o.pool?.max === undefined ? {} : { poolSize: o.pool.max }),
        extra: {
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
          ...ormSqlType.queryTimeoutOf(o),
          ...extraOf(native),
          ...(o.pool?.min === undefined ? {} : { min: o.pool.min }),
          ...(o.pool?.idleTimeoutMs === undefined
            ? {}
            : { idleTimeoutMillis: o.pool.idleTimeoutMs }),
          ...(o.statementTimeoutMs === undefined
            ? {}
            : { statement_timeout: o.statementTimeoutMs }),
        },
      };
    },
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    pingSql: 'SELECT 1',
    tlsOf: (settings, native) =>
      ormSqlType.sslOf(settings, sslOfNative(native), { on: {}, off: undefined }).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      // As the leyyo driver: TLS with mysql2's defaults (verified) by default off loopback
      // (common-1660), or the details of `.native({ ssl })`.
      return {
        type: 'mysql',
        ...server(o),
        ...ormSqlType.sslOf(o, sslOfNative(native), { on: {}, off: undefined }).options,
      };
    },
    libraryOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const { statementTimeoutMs, pool } = o;
      return Promise.resolve(
        mysqlWithTimeout(native.driver ?? requireOfTypeorm('mysql2'), {
          statementMs: statementTimeoutMs,
          acquireMs: pool?.acquireTimeoutMs,
          silentMs: ormSqlType.queryTimeoutOf(o).query_timeout ?? 0,
        }),
      );
    },
  },
  mssql: {
    packageName: '@leyyo/sql-mssql',
    config: 'leyyo.sql.mssql.SqlMssqlConfig',
    load: async () => (await import('@leyyo/sql-mssql')).SqlMssql,
    pingSql: 'SELECT 1',
    // Encrypted with the certificate verified by default off loopback (common-1660); a private
    // CA goes to `.native({ options: { cryptoCredentialsDetails: { ca } } })`.
    tlsOf: (settings, native) => ormSqlType.mssqlOf(settings, mssqlOfNative(native)).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const { connectTimeout, poolSize, ...rest } = server(o);
      // The `mssql` library's names: its pool (tarn) waits `acquireTimeoutMillis` for a connection.
      const own = (native as { pool?: object }).pool;
      return {
        type: 'mssql',
        ...rest,
        options: {
          ...mssqlOfNative(native),
          ...ormSqlType.mssqlOf(o, mssqlOfNative(native)).options,
        },
        ...(connectTimeout === undefined ? {} : { connectionTimeout: connectTimeout }),
        ...(o.statementTimeoutMs === undefined ? {} : { requestTimeout: o.statementTimeoutMs }),
        pool: {
          ...own,
          ...(poolSize === undefined ? {} : { max: poolSize }),
          ...(o.pool?.min === undefined ? {} : { min: o.pool.min }),
          ...(o.pool?.acquireTimeoutMs === undefined
            ? {}
            : { acquireTimeoutMillis: o.pool.acquireTimeoutMs }),
        },
      };
    },
  },
  oracle: {
    packageName: '@leyyo/sql-oracle',
    config: 'leyyo.sql.oracle.SqlOracleConfig',
    load: async () => (await import('@leyyo/sql-oracle')).SqlOracle,
    pingSql: 'SELECT 1 FROM DUAL',
    libraryOf: async (settings) =>
      oracleWithLimit(
        (await import('@leyyo/sql-oracle/sdk')).oracledb,
        settings as SqlServerOptions,
      ),
    // TLS is the tcps scheme, on by default off loopback (common-1660); node-oracledb checks the
    // server's certificate and name.
    tlsOf: (settings) => ormSqlType.tlsOf(ormSqlType.isTlsOn(settings)),
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const { database, ...rest } = server(o);
      const extra = extraOf(native);
      return {
        type: 'oracle',
        ...rest,
        // The leyyo driver's `database` is Oracle's service name; TLS is the tcps scheme.
        ...(ormSqlType.isTlsOn(o)
          ? { connectString: oracleConnectString(o) }
          : { serviceName: database }),
        ...(o.statementTimeoutMs === undefined
          ? {}
          : {
              extra: {
                ...extra,
                sessionCallback: oracleSessionCallback(o.statementTimeoutMs, extra),
              },
            }),
      };
    },
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    pingSql: 'SELECT 1',
    // TypeORM's SQLite driver is better-sqlite3, not the `node:sqlite` of the leyyo driver.
    // `timeout` is the busy timeout; better-sqlite3's default is that of the leyyo driver, 5 s.
    optionsOf: (settings, native) => {
      const o = settings as SqlSqliteOptions;
      const timeout = (native as { timeout?: number }).timeout ?? o.busyTimeoutMs;
      return {
        type: 'better-sqlite3',
        database: o.file,
        ...(o.isReadOnly === true ? { readonly: true } : {}),
        ...(timeout === undefined ? {} : { timeout }),
      };
    },
    libraryOf: (_settings, native) =>
      Promise.resolve(typeormSqliteLibrary.of(native.driver ?? requireOfTypeorm('better-sqlite3'))),
    holdOf: async (owner, settings, native) => {
      const { sqliteFiles } = await import('@leyyo/sql-sqlite');
      const o = settings as SqlSqliteOptions;
      return sqliteFiles.hold({
        owner,
        library: 'better-sqlite3',
        copy: native.driver ?? requireOfTypeorm('better-sqlite3'),
        // As better-sqlite3 reads it: no `file:` URI, no spaces around it.
        file: o.file.trim(),
        isReadOnly: o.isReadOnly ?? false,
        reason: o.secondLibrary?.reason,
      });
    },
  },
};

const log = logger.named(FQN.of('OrmTypeorm'));

/** Keeps `initialize()` to the connection; `_makeSchema` does the rest. */
const NO_SCHEMA_WORK = { dropSchema: false, migrationsRun: false, synchronize: false } as const;

/** Loads a module as TypeORM does (its `driver` option missing): from TypeORM's own place. */
function requireOfTypeorm(name: string): unknown {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve('typeorm'))(name);
}

/** The part of mysql2's (callback) module and pool the time limits need. */
interface Mysql2Module {
  createPool(options: object): Mysql2Pool;
  createConnection(options: object): object;
}

/** A pool of mysql2. */
interface Mysql2Pool {
  on(event: 'connection', listener: (connection: Mysql2Connection) => void): void;
  getConnection(done: (e: unknown, connection?: Mysql2Connection) => void): void;
}

/** A connection of mysql2's pool. */
interface Mysql2Connection {
  query(sql: string, callback: (e: unknown) => void): void;
  release?(): void;
}

/** The time limits of the pools of `mysqlWithTimeout`, in milliseconds; missing or `0` is none. */
interface MysqlLimits {
  readonly statementMs: number | undefined;
  readonly acquireMs: number | undefined;
  /** How long a statement may stay without an answer. */
  readonly silentMs: number;
}

/**
 * mysql2 whose pools limit every statement of a new connection to `statementMs`
 * (`max_execution_time` of the session; MySQL applies it to `SELECT`) and wait at most
 * `acquireMs` for a free connection (`SqlTimeoutError`, op `acquire`), as neither TypeORM nor
 * mysql2's pool has an option for them; a connection whose statement got no answer within
 * `silentMs` is ended and its statement stopped on the server (`ormMysqlSilence`); a connection the pool hands out after its wait was given
 * up goes back at once. The other members are mysql2's.
 */
function mysqlWithTimeout(library: unknown, limits: MysqlLimits): unknown {
  const mysql = library as Mysql2Module;
  const { statementMs, acquireMs, silentMs } = limits;
  const sql =
    statementMs === undefined
      ? undefined
      : `SET SESSION max_execution_time = ${String(Math.max(0, Math.trunc(statementMs)))}`;
  return Object.assign(Object.create(mysql) as object, {
    createPool: (options: object) => {
      const { database, connectAttributes } = options as {
        database?: string;
        connectAttributes?: unknown;
      };
      const pool = mysql.createPool({
        ...options,
        connectAttributes: ormMysqlSilence.attributesOf(connectAttributes),
      });
      pool.on('connection', (connection) => {
        ormMysqlSilence.watch(connection, {
          limitMs: silentMs,
          errorOf: () =>
            new leyyoSql.SqlTimeoutError({ database, op: 'execute', timeoutMs: silentMs }),
          connect: (own) => mysql.createConnection(own),
        });
      });
      if (sql !== undefined) {
        // Before the pool hands the connection out: mysql2 runs its commands in order.
        pool.on('connection', (connection) => {
          connection.query(sql, (e) => {
            if (e !== null && e !== undefined) {
              log.warn('the statement timeout of a MySQL connection is not set', e);
            }
          });
        });
      }
      if (acquireMs !== undefined && acquireMs > 0) {
        const getConnection = pool.getConnection.bind(pool);
        // mysql2's own `query` of the pool calls this one too.
        pool.getConnection = (done) => {
          let isLate = false;
          const timer = setTimeout(() => {
            isLate = true;
            // A throw of the caller's callback in a timer would end the process.
            try {
              done(
                new leyyoSql.SqlTimeoutError({
                  database,
                  op: 'acquire',
                  timeoutMs: acquireMs,
                }),
              );
            } catch (e) {
              log.warn('The callback of a MySQL acquire timeout failed', e);
            }
          }, acquireMs);
          getConnection((e, connection) => {
            if (isLate) {
              connection?.release?.();
              return;
            }
            clearTimeout(timer);
            done(e, connection);
          });
        };
      }
      return pool;
    },
  });
}

/** The part of a client of `pg` the pool below needs. */
interface PgClient {
  on(event: 'error', listener: (e: unknown) => void): void;
  query(...args: unknown[]): unknown;
  end(): Promise<void>;
}

/** The part of the `pg` module and its pool the error listener needs. */
interface PgModule {
  Pool: new (options: object) => {
    on(event: 'connect', listener: (client: PgClient) => void): void;
  };
}

/**
 * `pg` whose pools give every client an `'error'` listener when it connects. pg-pool removes its
 * own listener of an idle client while the client is checked out, and TypeORM adds none, so a
 * client that loses its server while a query runner holds it (a restart, a killed backend) would
 * end the process. The error still reaches the query that runs on it.
 *
 * A client whose query ran out of `query_timeout` still waits for that query's answer, and TypeORM
 * gives it back to the pool as a good one; `ormPgSilence` ends it, so the pool drops it. The other
 * members are pg's.
 */
function pgWithErrorListener(library: unknown): unknown {
  const pg = library as PgModule;
  class Pool extends pg.Pool {
    constructor(options: object) {
      super(options);
      this.on('connect', (client) => {
        client.on('error', (e) => {
          log.warn('A PostgreSQL connection of TypeORM failed', e);
        });
        ormPgSilence.watch(client);
      });
    }
  }
  return Object.assign(Object.create(pg) as object, { Pool });
}

/** The part of node-oracledb's module the limit needs; TypeORM gives a callback. */
interface OracleModule {
  createPool(options: object, done: (e: unknown, pool?: object | null) => void): void;
}

/**
 * node-oracledb whose pools hold every call to the statement timeout, also one whose session does
 * not answer the break of its `callTimeout` (`ormOracleStall`). The other members are the library's.
 */
function oracleWithLimit(library: unknown, o: SqlServerOptions): unknown {
  const { statementTimeoutMs, database } = o;
  if (statementTimeoutMs === undefined) {
    return library;
  }
  const oracle = library as OracleModule;
  const createPool: OracleModule['createPool'] = (options, done) => {
    oracle.createPool(options, (e, pool) => {
      if (pool !== undefined && pool !== null) {
        ormOracleStall.watchPool(
          pool,
          statementTimeoutMs,
          () =>
            new leyyoSql.SqlTimeoutError({
              database,
              op: 'execute',
              timeoutMs: statementTimeoutMs,
            }),
        );
      }
      done(e, pool);
    });
  };
  return new Proxy(oracle, {
    get: (target, name): unknown =>
      name === 'createPool' ? createPool : Reflect.get(target, name),
  });
}

/** An Easy Connect string over TLS, as the leyyo Oracle driver makes it. */
function oracleConnectString(o: SqlServerOptions): string {
  const port = o.port === undefined ? '' : `:${String(o.port)}`;
  return `tcps://${o.host}${port}/${o.database}`;
}

/** The `sessionCallback` of node-oracledb's pool that sets the call timeout of a new session. */
function oracleSessionCallback(
  timeoutMs: number,
  extra: Readonly<Record<string, unknown>>,
): (connection: { callTimeout: number }, tag: string, done: () => void) => void {
  // The application's own callback runs after it; node-oracledb also takes a PL/SQL name, which
  // runs only for tagged connections and has no function to call.
  const own = extra['sessionCallback'];
  return (connection, tag, done) => {
    connection.callTimeout = timeoutMs;
    if (typeof own === 'function') {
      (own as (c: object, tag: string, done: () => void) => void)(connection, tag, done);
    } else {
      done();
    }
  };
}

/** The connection fields every server database of TypeORM takes, from a leyyo driver's options. */
function server(o: SqlServerOptions): Record<string, unknown> {
  return {
    host: o.host,
    ...(o.port === undefined ? {} : { port: o.port }),
    username: o.user,
    ...(o.password === undefined ? {} : { password: o.password }),
    database: o.database,
    ...(o.pool?.max === undefined ? {} : { poolSize: o.pool.max }),
    ...(o.connectTimeoutMs === undefined ? {} : { connectTimeout: o.connectTimeoutMs }),
  };
}

/** What the setup gives the instance. */
interface OrmTypeormGiven {
  readonly type: OrmTypeormType;
  readonly entry: OrmTypeormTypeEntry;
  readonly options: object | undefined;
  readonly entities: readonly OrmTypeormEntitySource[];
  readonly hook: OrmTypeormSchemaHook | undefined;
  readonly native: OrmTypeormNative;
  readonly search: OrmSearchRef | undefined;
}

/** The TypeORM instances of the process: `typeorms.get('reports')`. */
export const typeorms: OrmPool<OrmTypeorm> = createOrmPool<OrmTypeorm>('typeorm');

/**
 * The setup of a TypeORM instance: `.configure(type, options?)` and `.entities(...)` (required),
 * `.schema(...)` and `.native(...)` (optional), `.attach()`. Each method is called at most once;
 * a setup is attached once, and one left without `.attach()` is attached at the start.
 */
export class OrmTypeormSetup extends OrmSetup<OrmTypeorm> {
  private _given:
    { type: OrmTypeormType; entry: OrmTypeormTypeEntry; options: object | undefined } | undefined;
  private _entities: readonly OrmTypeormEntitySource[] | undefined;
  private _hook: OrmTypeormSchemaHook | undefined;
  private _native: OrmTypeormNative | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(typeorms, name);
  }

  /**
   * The database type and the options of its SQL driver. Without options the driver's config is
   * read at bootstrap (`.configure('postgres')` reads `SQL_POSTGRES_*`, an instance named
   * `reports` `SQL_POSTGRES_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.typeorm.unknown-type`, `leyyo.orm.repeated-option`,
   * `leyyo.orm.attached`.
   */
  configure<T extends OrmTypeormType>(type: T, options?: OrmTypeormTypes[T]): this {
    this.assertOpen();
    this.assertOnce(this._given, 'configure');
    const entry = ormSqlType.entryOf(TYPES, type, SQL_TYPE);
    this._given = { type, entry, options };
    return this;
  }

  /**
   * The entities of the instance: classes with `@TypeormEntity`, or `EntitySchema`s by hand.
   * @throws {DeveloperError} `leyyo.orm.typeorm.no-entities` for an empty list,
   * `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  entities(...entities: OrmTypeormEntitySource[]): this {
    this.assertOpen();
    this.assertOnce(this._entities, 'entities');
    if (entities.length === 0) {
      throw new DeveloperError(
        'leyyo.orm.typeorm.no-entities',
        `.entities(...) of the TypeORM setup "${this.name}" needs an entity`,
        {
          name: this.name,
          hint: 'The data source is built with the entities it is given; an empty list leaves it without metadata.',
          fix: 'Pass the entity classes (with @TypeormEntity) or EntitySchemas: .entities(Note, User).',
        },
      );
    }
    this._entities = entities;
    return this;
  }

  /**
   * A function that changes the options of the entity schema of every class before the schema is
   * made.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  schema(hook: OrmTypeormSchemaHook): this {
    this.assertOpen();
    this.assertOnce(this._hook, 'schema');
    this._hook = hook;
    return this;
  }

  /**
   * TypeORM's own options of the data source (`synchronize`, `logging`, `subscribers`, ...).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  native(options: OrmTypeormNative): this {
    this.assertOpen();
    this.assertOnce(this._native, 'native');
    this._native = options;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the entities with `@Search` fields are indexed in: its name in
   * `searches` or the engine. Inserted, saved and removed entities are written into it by a
   * subscriber; `lookups` and `search` read it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  search(engine: OrmSearchRef = 'main'): this {
    this.assertOpen();
    this.assertOnce(this._search, 'search');
    this._search = engine;
    return this;
  }

  /**
   * Creates the instance and adds it to the pool; its data source opens at bootstrap. The entity
   * schemas of the classes are built here, so a wrong class fails at once.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options`, `leyyo.orm.attached`,
   * `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`, and the errors of the schema builder.
   */
  attach(): OrmTypeorm {
    this.assertOpen();
    const given = this.assertGiven(this._given, 'configure');
    const entities = this.assertGiven(this._entities, 'entities');
    for (const entity of entities) {
      if (typeof entity === 'function') {
        typeormSchemas.options(entity);
      }
    }
    return this.finish(
      () =>
        new OrmTypeorm(this.name, {
          ...given,
          entities,
          hook: this._hook,
          native: this._native ?? {},
          search: this._search,
        }),
    );
  }
}

/**
 * TypeORM on a SQL database of a type: `OrmTypeorm.create().configure('postgres')
 * .entities(User, Order).attach()`. The connection's settings are the ones of the type's SQL
 * driver (its config, or the options given); TypeORM opens a pool of its own, since it takes no
 * outside pool. The data source opens at bootstrap and closes at shutdown.
 */
export class OrmTypeorm {
  /** The name of the instance, unique among the TypeORM instances of the process. */
  readonly name: string;
  /** The database type, e.g. `postgres`. */
  readonly type: OrmTypeormType;
  private readonly _given: OrmTypeormGiven;
  private _native: DataSource | undefined;
  /** The data source while its schema work still runs: connected, not yet given out. */
  private _source: DataSource | undefined;
  /** The driver of the type, never opened: it maps the errors of its library (`mapError`). */
  private _errors: SqlBase | undefined;
  private readonly _listings = new Map<AnyClass, OrmListing<ObjectLiteral>>();
  private readonly _opening = createOrmOpening();
  /** Lets the file of a SQLite database go. */
  private _letGo: (() => void) | undefined;

  /** The setup of a TypeORM instance. */
  static create(name?: string): OrmTypeormSetup {
    return new OrmTypeormSetup(name);
  }

  /** Created by `OrmTypeormSetup.attach()`; never call it yourself. */
  constructor(name: string, given: OrmTypeormGiven) {
    this.name = name;
    this.type = given.type;
    this._given = given;
    // Options given in code are checked at attach; a config section when it is read (at start).
    if (given.options !== undefined) {
      this._checkTransport(given.options);
    }
  }

  /**
   * The TypeORM data source, open after bootstrap.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get native(): DataSource {
    if (this._native === undefined) {
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        `The connection of the TypeORM instance "${this.name}" is known once the application starts`,
        {
          kind: 'typeorm',
          name: this.name,
          hint: 'OrmTypeormHost initializes the data source at bootstrap; before it, native and its repositories have nothing to give.',
          fix: 'Read native or repository(...) in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
        },
      );
    }
    return this._native;
  }

  /**
   * The repository of an entity class given to `.entities(...)`, or of an entity name.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap, and TypeORM's error for
   * an entity the instance does not have.
   */
  repository<T extends ObjectLiteral>(
    entity: (abstract new (...args: never[]) => T) | string,
  ): Repository<T> {
    const name = typeof entity === 'string' ? entity : typeormSchemas.nameOf(entity);
    return this.native.getRepository<T>(name);
  }

  /** The health check of the data source: `SELECT 1`. */
  async ping(): Promise<void> {
    await this.native.query(this._given.entry.pingSql);
  }

  /**
   * Reads the connection's settings from the type's SQL driver and opens the data source.
   * `OrmTypeormHost` calls it at bootstrap, after the config is loaded. A call while one runs
   * waits for it (one data source is opened); a failed one leaves nothing open.
   * @throws {DeveloperError} `leyyo.orm.typeorm.missing-driver` when the driver is not
   * installed, the errors of the driver's config, and TypeORM's errors of the connect.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    await this._opening.run(() => this._open(signal));
  }

  /**
   * The first part of `resolve`: opens the data source without its schema work (`dropSchema`,
   * `migrationsRun`, `synchronize`), which `resolve` does next and which may take longer than an
   * open. The pool calls it at bootstrap.
   * @throws {DeveloperError} and the errors of the connect, as `resolve`.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    await this._opening.run(async () => {
      await this._connect(signal);
    });
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes with TLS and the certificate verified unless the SQL driver's options have
   * `insecure: { reason }`.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(settings: object): void {
    const { tlsOf } = this._given.entry;
    if (tlsOf === undefined) {
      return;
    }
    const prefix = `SQL_${this.type.toUpperCase()}`;
    ormSqlType.checkTransport({
      type: this.type,
      name: this.name,
      settings,
      tls: tlsOf(settings, this._given.native),
      setting: `${prefix}_SSL, the ssl or options of .native(...), or ${prefix}_INSECURE_REASON`,
    });
  }

  /** Opens the data source without its schema work; a failed one leaves nothing open. */
  private async _connect(signal: AbortSignal | undefined): Promise<DataSource> {
    if (this._source !== undefined) {
      return this._source;
    }
    const { type, entry, options } = this._given;
    // Built only to read its settings and to map the errors of its library; it is never opened.
    const built = await ormSqlType.build(entry, { name: this.name, type, options }, SQL_TYPE);
    this._errors = built;
    const settings = await ormSqlType.timeoutsOf(built.$leyyo.options());
    if (options === undefined) {
      this._checkTransport(settings);
    }
    const library = await entry.libraryOf?.(settings, this._given.native);
    const source = new DataSource({
      ...this._given.native,
      ...entry.optionsOf(settings, this._given.native),
      ...(library === undefined ? {} : { driver: library }),
      entities: this._entities(),
      ...NO_SCHEMA_WORK,
    } as DataSourceOptions);
    if (type === 'sqlite') {
      typeormSqliteMigrations.attach(source, this.name);
    } else {
      typeormServerMigrations.attach(source, this.name);
    }
    this._liftSchemaWork(source);
    const owner = `the TypeORM instance ${this.name}`;
    this._letGo = await entry.holdOf?.(owner, settings, this._given.native);
    try {
      await this._opening.within(
        signal,
        { kind: 'typeorm', name: this.name },
        { run: () => source.initialize(), drop: () => source.destroy() },
      );
    } catch (e) {
      this._freeFile();
      throw e;
    }
    this._source = source;
    return source;
  }

  /** Runs migrations and schema work without the client's limit on a statement (`ormLimitLift`). */
  private _liftSchemaWork(source: DataSource): void {
    const runMigrations = source.runMigrations.bind(source);
    const undoLastMigration = source.undoLastMigration.bind(source);
    const synchronize = source.synchronize.bind(source);
    const dropDatabase = source.dropDatabase.bind(source);
    source.runMigrations = (o) => ormLimitLift.run(() => runMigrations(o));
    source.undoLastMigration = (o) => ormLimitLift.run(() => undoLastMigration(o));
    source.synchronize = (o) => ormLimitLift.run(() => synchronize(o));
    source.dropDatabase = () => ormLimitLift.run(() => dropDatabase());
  }

  /** Does the schema work of `.native(...)`, as TypeORM's `initialize()` does it. */
  private async _makeSchema(source: DataSource): Promise<void> {
    const {
      dropSchema = false,
      migrationsRun = false,
      migrationsTransactionMode = 'all',
      synchronize = false,
    } = this._given.native;
    source.setOptions({ dropSchema, migrationsRun, synchronize });
    if (dropSchema) {
      await source.dropDatabase();
    }
    if (migrationsRun) {
      await source.runMigrations({ transaction: migrationsTransactionMode });
    }
    if (synchronize) {
      await source.synchronize();
    }
  }

  /** Opens the data source; on a failure after it opened, it is destroyed again. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    const source = await this._connect(signal);
    this._source = undefined;
    try {
      await this._makeSchema(source);
      if (this.type === 'sqlite') {
        TypeormSqliteSerial.attach(source);
      }
      source.subscribers.push(this._measuring());
      this._native = source;
      await this._attachSearch(source);
    } catch (e) {
      this._native = undefined;
      await source.destroy().catch((closing: unknown) => {
        log.warn('A TypeORM data source that failed to open did not close', closing, {
          name: this.name,
        });
      });
      this._freeFile();
      throw e;
    }
  }

  /** Lets the file of the database go, once it is closed. */
  private _freeFile(): void {
    this._letGo?.();
    this._letGo = undefined;
  }

  /**
   * The listing of an entity class given to `.entities(...)`: its lookups and its search index.
   * @throws {DeveloperError} `leyyo.orm.typeorm.unknown-entity`, and the errors of `OrmListing`.
   */
  listing(cls: AnyClass): OrmListing<ObjectLiteral> {
    let listing = this._listings.get(cls);
    if (listing === undefined) {
      if (!this._given.entities.includes(cls)) {
        throw new DeveloperError(
          'leyyo.orm.typeorm.unknown-entity',
          `${cls.name} is not an entity of the TypeORM instance "${this.name}"`,
          {
            name: this.name,
            entity: cls.name,
            hint: 'An instance lists and searches only the entity classes given to its .entities(...).',
            fix: `Add ${cls.name} to .entities(...) of the "${this.name}" setup, or use the instance that has it: typeorms.get('other-name').`,
          },
        );
      }
      const key = typeormSchemas.primaryOf(cls);
      const repository = (): Repository<ObjectLiteral> =>
        this.repository(typeormSchemas.nameOf(cls));
      listing = new OrmListing<ObjectLiteral>(
        cls,
        {
          byIds: async (ids) => repository().findBy({ [key]: In([...ids]) }),
          page: async (offset, limit) => {
            const [rows, total] = await repository().findAndCount({
              order: { [key]: 'ASC' },
              skip: offset,
              take: limit,
            });
            return { rows, total };
          },
        },
        key,
        typeormMeta.primaryKey(cls, key)?.generated === 'uuid' ? 'uuid' : undefined,
      );
      this._listings.set(cls, listing);
    }
    return listing;
  }

  /** A page of lookups of an entity (`g:pag.5.1`); a query searches its index. */
  lookups(cls: AnyClass, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(cls).lookups(request);
  }

  /** The lookups of the ids of an entity, in their order. */
  lookupsOf(cls: AnyClass, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(cls).lookupsOf(ids);
  }

  /** The entities that match a search of their index. */
  search<T extends ObjectLiteral>(
    cls: abstract new (...args: never[]) => T,
    request: SearchRequest,
  ): Promise<OrmPage<T>> {
    return this.listing(cls).search(request) as Promise<OrmPage<T>>;
  }

  /**
   * The error of leyyo for an error this instance's ORM threw (`ormErrorMapper.map`): a taken
   * unique key is `SqlDuplicateError` (409), a foreign key or not-null failure
   * `SqlIntegrityError`, a deadlock `SqlDeadlockError`, a lost connection `SqlUnavailableError`
   * (`SqlConstraintError` for both on an older `@leyyo/sql`); any other error is returned as it
   * is. TypeORM wraps every error of the driver in its own `QueryFailedError` and has no
   * hook to replace it, so the application maps them: `throw typeorm.mapError(e)`, or in its
   * error handler.
   * `op` names the call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, SQL_ERRORS, this._errors, {
      connection: this._errors?.name ?? this.name,
      driver: 'typeorm',
      op,
    });
  }

  /** Writes every row of an entity into its index again; returns how many. */
  reindex(cls: AnyClass): Promise<number> {
    return this.listing(cls).reindex();
  }

  /** A subscriber that hands every query to `ormTypeormMetrics`, by its first keyword. */
  private _measuring(): EntitySubscriberInterface {
    const connection = this.name;
    return {
      afterQuery: (event) => {
        const statement = OrmMetricsImpl.statementOf(event.query);
        ormTypeormMetrics.executed(
          connection,
          statement,
          event.success ? 'ok' : 'error',
          (event.executionTime ?? 0) / 1000,
        );
      },
    };
  }

  /**
   * Uses the engine of `.search(...)` for the entities with a search index, and adds the
   * subscriber that keeps them current.
   */
  private async _attachSearch(source: DataSource): Promise<void> {
    const ref = this._given.search;
    if (ref === undefined) {
      return;
    }
    const engine = await ormSearchEngines.resolve(ref);
    const byTarget = new Map<unknown, OrmListing<ObjectLiteral>>();
    for (const entity of this._given.entities) {
      if (typeof entity === 'function') {
        const listing = this.listing(entity);
        if (listing.index !== undefined) {
          await listing.attachSearch(engine);
          byTarget.set(entity, listing);
        }
      }
    }
    if (byTarget.size > 0) {
      source.subscribers.push(this._subscriber(byTarget));
    }
  }

  /**
   * A subscriber that writes inserted and saved entities into their index and removes deleted
   * ones. Writes of the query builder (`update`, `delete` by condition) carry no entity and are not
   * seen; `reindex` covers them. Inside a transaction (`save` opens one) the index writes wait for
   * its commit and are dropped when it rolls back; a failure of the engine is logged, never thrown
   * to the writer (`OrmListing.keepIndexed`).
   */
  private _subscriber(
    byTarget: ReadonlyMap<unknown, OrmListing<ObjectLiteral>>,
  ): EntitySubscriberInterface<ObjectLiteral> {
    const listingOf = (target: unknown): OrmListing<ObjectLiteral> | undefined =>
      byTarget.get(target);
    // The index writes of each open transaction, by its query runner.
    const pending = new WeakMap<QueryRunner, (() => Promise<void>)[]>();
    const later = (
      runner: QueryRunner | undefined,
      listing: OrmListing<ObjectLiteral> | undefined,
      work: (listing: OrmListing<ObjectLiteral>) => Promise<void>,
    ): Promise<void> => {
      if (listing === undefined) {
        return Promise.resolve();
      }
      const task = (): Promise<void> => listing.keepIndexed(work);
      if (runner?.isTransactionActive !== true) {
        return task();
      }
      const tasks = pending.get(runner) ?? [];
      tasks.push(task);
      pending.set(runner, tasks);
      return Promise.resolve();
    };
    return {
      afterInsert: (event: InsertEvent<ObjectLiteral>) =>
        later(event.queryRunner, listingOf(event.metadata.target), (l) =>
          l.indexRows([event.entity]),
        ),
      afterUpdate: (event: UpdateEvent<ObjectLiteral>) => {
        const entity = event.entity;
        return entity === undefined
          ? Promise.resolve()
          : later(event.queryRunner, listingOf(event.metadata.target), (l) =>
              l.indexRows([entity]),
            );
      },
      afterRemove: (event: RemoveEvent<ObjectLiteral>) => {
        const id: unknown =
          event.entityId ??
          (event.databaseEntity as ObjectLiteral | undefined)?.[
            typeormSchemas.primaryOf(event.metadata.target as AnyClass)
          ];
        return typeof id === 'string' || typeof id === 'number'
          ? later(event.queryRunner, listingOf(event.metadata.target), (l) =>
              l.removeIds([String(id)]),
            )
          : Promise.resolve();
      },
      // A savepoint's commit or rollback leaves the transaction open: its writes wait for the
      // end. A row of a rolled-back savepoint may reach the index; reads leave it out, as it has
      // no row.
      afterTransactionCommit: async (event) => {
        if (event.queryRunner.isTransactionActive) {
          return;
        }
        const tasks = pending.get(event.queryRunner) ?? [];
        pending.delete(event.queryRunner);
        for (const task of tasks) {
          await task();
        }
      },
      afterTransactionRollback: (event) => {
        if (!event.queryRunner.isTransactionActive) {
          pending.delete(event.queryRunner);
        }
      },
    };
  }

  /** Closes the data source and its pool; an opening that runs is waited for, then closed. */
  async close(): Promise<void> {
    await this._opening.settled();
    const source = this._native ?? this._source;
    this._native = undefined;
    this._source = undefined;
    if (source?.isInitialized === true) {
      await source.destroy();
    }
    this._freeFile();
  }

  /** The entity schemas: built from the classes (through the hook), or given by hand. */
  private _entities(): EntitySchema[] {
    const { entities, hook } = this._given;
    return entities.map((entity) => {
      if (typeof entity !== 'function') {
        return entity;
      }
      return hook === undefined
        ? typeormSchemas.of(entity, this.type)
        : new EntitySchema(hook(typeormSchemas.options(entity, this.type), entity));
    });
  }
}
