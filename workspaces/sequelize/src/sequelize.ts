import { DeveloperError, type AnyClass, type TransportTls } from '@leyyo/core';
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
import type { SqlBase, SqlFileOptions, SqlServerOptions } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import type { SqlMssqlOptions } from '@leyyo/sql-mssql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlOracleOptions } from '@leyyo/sql-oracle';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import {
  Op,
  Sequelize,
  type Model,
  type ModelStatic,
  type Options,
  type Transaction,
} from 'sequelize';
import { sequelizeMeta } from './decorators.ts';
import { ormSequelizeMetrics } from './metrics.ts';
import { sequelizeModels, type SequelizeDefinition } from './model.ts';
import { sequelizeSqliteLibrary } from './sqlite-library.ts';
import { SequelizeSqliteSerial } from './sqlite-serial.ts';

/** The database types a Sequelize instance runs on, with the options of their SQL driver. */
export interface OrmSequelizeTypes {
  postgres: SqlPostgresOptions;
  mysql: SqlMysqlOptions;
  mssql: SqlMssqlOptions;
  oracle: SqlOracleOptions;
  sqlite: SqlSqliteOptions;
}

/** A database type of `OrmSequelizeTypes`. */
export type OrmSequelizeType = Extract<keyof OrmSequelizeTypes, string>;

/**
 * What `.define(...)` takes: called with what `define()` gets for every model class before it is
 * defined, returning what to define (attributes or options `@Field` cannot say).
 */
export type OrmSequelizeDefineHook = (
  definition: SequelizeDefinition,
  cls: AnyClass,
) => SequelizeDefinition;

/**
 * What `.native(...)` takes: Sequelize's own options (`logging`, `define`, `benchmark`, ...),
 * without what the connection owns.
 */
export type OrmSequelizeNative = Omit<
  Options,
  'dialect' | 'host' | 'port' | 'username' | 'password' | 'database' | 'pool'
>;

/** A database type: its SQL driver package and how its options become Sequelize's. */
interface OrmSequelizeTypeEntry {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmSqlDriver<SqlBase>>;
  readonly optionsOf: (settings: object, native: OrmSequelizeNative) => Options;
  /**
   * How the connection is protected as `optionsOf` opens it, for the transport policy of
   * `@leyyo/core` (common-1660); missing for a file (SQLite).
   */
  readonly tlsOf?: (settings: object, native: OrmSequelizeNative) => TransportTls;
  /**
   * What runs on every new connection (Sequelize's `afterConnect`), when the database has no
   * option for something the settings ask (the statement timeout of MySQL and Oracle).
   */
  readonly afterConnectOf?: (
    settings: object,
    sequelize: Sequelize,
  ) => ((connection: unknown) => Promise<void>) | undefined;
  /** The statement of the health check. */
  readonly pingSql: string;
  /**
   * The database library Sequelize is given (`dialectModule`), when it could not load it itself
   * (the copy the leyyo driver installed and re-exports) or when it has to be wrapped.
   */
  readonly libraryOf?: (settings: object, native: OrmSequelizeNative) => Promise<unknown>;
  /** What is changed on the new instance before anything runs on it. */
  readonly prepare?: (sequelize: Sequelize, settings: object, native: OrmSequelizeNative) => void;
  /**
   * Holds the file of the database while the instance has it open, for a type whose library brings a
   * SQLite of its own (`sqliteFiles` of `@leyyo/sql-sqlite`); `owner` names the instance.
   * @throws {DeveloperError} `leyyo.sql.sqlite.second-library`,
   * `leyyo.sql.sqlite.second-library-refused`.
   */
  readonly holdOf?: (
    owner: string,
    settings: object,
    native: OrmSequelizeNative,
  ) => Promise<() => void>;
}

/** The `dialectOptions` of `.native(...)`, as the TLS options are read from it. */
function dialectOf(native: OrmSequelizeNative): {
  readonly ssl?: unknown;
  readonly options?: { readonly trustServerCertificate?: unknown };
} {
  return native.dialectOptions ?? {};
}

/** A connection of mysql2 (callback API), as the statement timeout runs on it. */
interface MysqlConnection {
  query(sql: string, callback: (e: Error | null) => void): void;
}

/** The mysql2 Sequelize runs on, as its connection manager loaded it. */
interface Mysql2Module {
  createConnection(options: object): object;
}

/** `OPEN_READONLY` of sqlite3: the file is neither written nor made. */
const SQLITE_OPEN_READONLY = 1;

/** The error of a statement that got no answer in time. */
function timeoutOf(o: SqlServerOptions, timeoutMs: number): Error {
  return new leyyoSql.SqlTimeoutError({ database: o.database, op: 'execute', timeoutMs });
}

/** The connection fields of a server database, from a leyyo driver's options. */
function server(o: SqlServerOptions): Options {
  return {
    host: o.host,
    ...(o.port === undefined ? {} : { port: o.port }),
    username: o.user,
    ...(o.password === undefined ? {} : { password: o.password }),
    database: o.database,
    pool: poolOf(o),
  };
}

/** Sequelize's pool from a leyyo driver's options: `acquire` is its wait for a free connection. */
function poolOf(o: SqlServerOptions): NonNullable<Options['pool']> {
  return {
    ...(o.pool?.max === undefined ? {} : { max: o.pool.max }),
    ...(o.pool?.min === undefined ? {} : { min: o.pool.min }),
    ...(o.pool?.idleTimeoutMs === undefined ? {} : { idle: o.pool.idleTimeoutMs }),
    ...(o.pool?.acquireTimeoutMs === undefined ? {} : { acquire: o.pool.acquireTimeoutMs }),
  };
}

/** The error classes of `@leyyo/sql` the errors of the ORM map to. */
const SQL_ERRORS = ormErrorMapper.sqlClassesOf(leyyoSql);

/** The adapter's errors about its database types, for `ormSqlType`. */
const SQL_TYPE: OrmSqlTypeAsker = {
  unknownType: (type, known) =>
    new DeveloperError(
      'leyyo.orm.sequelize.unknown-type',
      `No Sequelize database type "${type}"; known: ${known.join(', ')}`,
      {
        type,
        known,
        hint: 'Each type maps to a SQL driver of leyyo and a Sequelize dialect; only the listed types have one.',
        fix: `Use one of the known types: OrmSequelize.create().configure('${known[0] ?? 'postgres'}').models(...).`,
      },
    ),
  missingDriver: (name, type, packageName, reason) =>
    new DeveloperError(
      'leyyo.orm.sequelize.missing-driver',
      `The Sequelize type ${type} needs ${packageName}; install it`,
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

const TYPES: Readonly<Record<OrmSequelizeType, OrmSequelizeTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    pingSql: 'SELECT 1',
    // As the leyyo driver: verified TLS by default off loopback, or the `ssl` of
    // `.native({ dialectOptions })` (common-1660).
    tlsOf: (settings, native) =>
      ormSqlType.sslOf(settings, dialectOf(native).ssl, { on: true, off: false }).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      return {
        dialect: 'postgres',
        host: o.host,
        ...(o.port === undefined ? {} : { port: o.port }),
        username: o.user,
        ...(o.password === undefined ? {} : { password: o.password }),
        database: o.database,
        pool: poolOf(o),
        dialectOptions: {
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
          ...ormSqlType.queryTimeoutOf(o),
          ...native.dialectOptions,
          ...ormSqlType.sslOf(o, dialectOf(native).ssl, { on: true, off: false }).options,
          ...(o.statementTimeoutMs === undefined
            ? {}
            : { statement_timeout: o.statementTimeoutMs }),
          ...(o.connectTimeoutMs === undefined
            ? {}
            : { connectionTimeoutMillis: o.connectTimeoutMs }),
        },
      };
    },
    // A connection whose statement got no answer is ended, so its ROLLBACK does not wait too.
    afterConnectOf: () => (connection) => {
      ormPgSilence.watch(connection as object);
      return Promise.resolve();
    },
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    pingSql: 'SELECT 1',
    tlsOf: (settings, native) =>
      ormSqlType.sslOf(settings, dialectOf(native).ssl, { on: {}, off: undefined }).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const dialectOptions = (native.dialectOptions ?? {}) as {
        ssl?: unknown;
        connectAttributes?: unknown;
      };
      return {
        dialect: 'mysql',
        ...server(o),
        dialectOptions: {
          ...dialectOptions,
          connectAttributes: ormMysqlSilence.attributesOf(dialectOptions.connectAttributes),
          // As the leyyo driver: TLS with mysql2's defaults (verified) by default off loopback
          // (common-1660), or the details of `.native(...)`.
          ...ormSqlType.sslOf(o, dialectOptions.ssl, { on: {}, off: undefined }).options,
          ...(o.connectTimeoutMs === undefined ? {} : { connectTimeout: o.connectTimeoutMs }),
        },
      };
    },
    afterConnectOf: (settings, sequelize) => {
      const o = settings as SqlServerOptions;
      const { statementTimeoutMs } = o;
      if (statementTimeoutMs === undefined) {
        return undefined;
      }
      const { lib: mysql } = sequelize.connectionManager as unknown as { lib: Mysql2Module };
      const limitMs = ormSqlType.queryTimeoutOf(o).query_timeout ?? 0;
      const errorOf = (): Error => timeoutOf(o, limitMs);
      // MySQL's limit of the session (it applies to SELECT); Sequelize has no option for it.
      const sql = `SET SESSION max_execution_time = ${String(Math.max(0, Math.trunc(statementTimeoutMs)))}`;
      return (connection) => {
        // A server that fell silent, and writes, which that limit does not end.
        ormMysqlSilence.watch(connection as object, {
          limitMs,
          errorOf,
          connect: (options) => mysql.createConnection(options),
        });
        return new Promise<void>((resolve, reject) => {
          (connection as MysqlConnection).query(sql, (e) => {
            if (e === null) {
              resolve();
            } else {
              reject(e);
            }
          });
        });
      };
    },
  },
  mssql: {
    packageName: '@leyyo/sql-mssql',
    config: 'leyyo.sql.mssql.SqlMssqlConfig',
    load: async () => (await import('@leyyo/sql-mssql')).SqlMssql,
    pingSql: 'SELECT 1',
    // Sequelize's SQL Server dialect runs on tedious, which this package installs.
    // tedious's names: `connectTimeout` and `requestTimeout` (every statement).
    // Encrypted with the certificate verified by default off loopback (common-1660); a private
    // CA goes to `.native({ dialectOptions: { options: { cryptoCredentialsDetails: { ca } } } })`.
    tlsOf: (settings, native) => ormSqlType.mssqlOf(settings, dialectOf(native).options).tls,
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const own = dialectOf(native).options;
      return {
        dialect: 'mssql',
        ...server(o),
        dialectOptions: {
          options: {
            ...own,
            ...ormSqlType.mssqlOf(o, own).options,
            ...(o.connectTimeoutMs === undefined ? {} : { connectTimeout: o.connectTimeoutMs }),
            ...(o.statementTimeoutMs === undefined ? {} : { requestTimeout: o.statementTimeoutMs }),
          },
        },
      };
    },
  },
  oracle: {
    packageName: '@leyyo/sql-oracle',
    config: 'leyyo.sql.oracle.SqlOracleConfig',
    load: async () => (await import('@leyyo/sql-oracle')).SqlOracle,
    pingSql: 'SELECT 1 FROM DUAL',
    libraryOf: async () => (await import('@leyyo/sql-oracle/sdk')).oracledb,
    // The leyyo driver's `database` is Oracle's service name; TLS is the tcps scheme, on by
    // default off loopback (common-1660); node-oracledb checks the server's certificate and name.
    tlsOf: (settings) => ormSqlType.tlsOf(ormSqlType.isTlsOn(settings)),
    optionsOf: (settings, native) => {
      const o = settings as SqlServerOptions;
      const port = o.port === undefined ? '' : `:${String(o.port)}`;
      return {
        dialect: 'oracle',
        ...server(o),
        ...(ormSqlType.isTlsOn(o)
          ? {
              dialectOptions: {
                ...native.dialectOptions,
                connectString: `tcps://${o.host}${port}/${o.database}`,
              },
            }
          : {}),
      };
    },
    // node-oracledb's limit of every call of the connection, kept also when the server does not
    // answer its break.
    afterConnectOf: (settings) => {
      const o = settings as SqlServerOptions;
      const { statementTimeoutMs } = o;
      return statementTimeoutMs === undefined
        ? undefined
        : (connection) => {
            ormOracleStall.watch(connection as object, statementTimeoutMs, () =>
              timeoutOf(o, statementTimeoutMs),
            );
            return Promise.resolve();
          };
    },
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    pingSql: 'SELECT 1',
    // Sequelize's SQLite dialect runs on sqlite3, which this package installs, not on `node:sqlite`.
    // Sequelize runs a statement refused for a lock five times, so it would wait five times the
    // busy timeout; once is enough, since SQLite itself waits (`sequelizeSqliteLibrary`).
    optionsOf: (settings, native) => ({
      dialect: 'sqlite',
      storage: (settings as SqlFileOptions).file,
      retry: native.retry ?? { max: 1, match: ['SQLITE_BUSY: database is locked'] },
      // Sequelize opens the file for writing, and makes it, unless it is told the mode.
      ...((settings as SqlFileOptions).isReadOnly === true
        ? { dialectOptions: { ...native.dialectOptions, mode: SQLITE_OPEN_READONLY } }
        : {}),
    }),
    holdOf: async (owner, settings, native) => {
      const { sqliteFiles } = await import('@leyyo/sql-sqlite');
      const o = settings as SqlSqliteOptions;
      return sqliteFiles.hold({
        owner,
        library: 'sqlite3',
        copy: native.dialectModule ?? (await import('sqlite3')).default,
        // As sqlite3 reads it: no `file:` URI.
        file: o.file,
        isReadOnly: o.isReadOnly ?? false,
        reason: o.secondLibrary?.reason,
      });
    },
    libraryOf: async (settings, native) =>
      sequelizeSqliteLibrary.of(
        native.dialectModule ?? (await import('sqlite3')).default,
        (settings as SqlSqliteOptions).busyTimeoutMs,
      ),
    prepare: (sequelize, settings, native) => {
      SequelizeSqliteSerial.attach(
        sequelize,
        native.transactionType,
        (settings as SqlFileOptions).acquireTimeoutMs ??
          leyyoSql.SQL_TIMEOUT_DEFAULTS.fileAcquireMs,
      );
    },
  },
};

/** What the setup gives the instance. */
interface OrmSequelizeGiven {
  readonly type: OrmSequelizeType;
  readonly entry: OrmSequelizeTypeEntry;
  readonly options: object | undefined;
  readonly models: readonly AnyClass[];
  readonly hook: OrmSequelizeDefineHook | undefined;
  readonly native: OrmSequelizeNative;
  readonly search: OrmSearchRef | undefined;
}

/** A row of a model, as the listing reads it. */
type SequelizeRow = Model & Record<string, unknown>;

/** The Sequelize instances of the process: `sequelizes.get('reports')`. */
export const sequelizes: OrmPool<OrmSequelize> = createOrmPool<OrmSequelize>('sequelize');

/**
 * The setup of a Sequelize instance: `.configure(type, options?)` and `.models(...)` (required),
 * `.define(...)`, `.native(...)` and `.search(...)` (optional), `.attach()`. Each method is called
 * at most once; a setup is attached once, and one left without `.attach()` is attached at the start.
 */
export class OrmSequelizeSetup extends OrmSetup<OrmSequelize> {
  private _given:
    | { type: OrmSequelizeType; entry: OrmSequelizeTypeEntry; options: object | undefined }
    | undefined;
  private _models: readonly AnyClass[] | undefined;
  private _hook: OrmSequelizeDefineHook | undefined;
  private _native: OrmSequelizeNative | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(sequelizes, name);
  }

  /**
   * The database type and the options of its SQL driver. Without options the driver's config is
   * read at bootstrap (`.configure('postgres')` reads `SQL_POSTGRES_*`, an instance named
   * `reports` `SQL_POSTGRES_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.sequelize.unknown-type`, `leyyo.orm.repeated-option`,
   * `leyyo.orm.attached`.
   */
  configure<T extends OrmSequelizeType>(type: T, options?: OrmSequelizeTypes[T]): this {
    this.assertOpen();
    this.assertOnce(this._given, 'configure');
    const entry = ormSqlType.entryOf(TYPES, type, SQL_TYPE);
    this._given = { type, entry, options };
    return this;
  }

  /**
   * The model classes of the instance, with `@SequelizeModel`.
   * @throws {DeveloperError} `leyyo.orm.sequelize.no-models` for an empty list,
   * `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  models(...models: AnyClass[]): this {
    this.assertOpen();
    this.assertOnce(this._models, 'models');
    if (models.length === 0) {
      throw new DeveloperError(
        'leyyo.orm.sequelize.no-models',
        `.models(...) of the Sequelize setup "${this.name}" needs a model`,
        {
          name: this.name,
          hint: 'The instance defines the models it is given on its connection; an empty list gives it nothing to work with.',
          fix: 'Pass the model classes (with @SequelizeModel): .models(Item, Shelf).',
        },
      );
    }
    this._models = models;
    return this;
  }

  /**
   * A function that changes what `define()` gets for every model class.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  define(hook: OrmSequelizeDefineHook): this {
    this.assertOpen();
    this.assertOnce(this._hook, 'define');
    this._hook = hook;
    return this;
  }

  /**
   * Sequelize's own options (`logging`, `define`, ...).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  native(options: OrmSequelizeNative): this {
    this.assertOpen();
    this.assertOnce(this._native, 'native');
    this._native = options;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the models with `@Search` fields are indexed in: its name in
   * `searches` or the engine. Created, saved and destroyed rows are written into it by hooks of
   * the models; `lookups` and `search` read it.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  search(engine: OrmSearchRef = 'main'): this {
    this.assertOpen();
    this.assertOnce(this._search, 'search');
    this._search = engine;
    return this;
  }

  /**
   * Creates the instance and adds it to the pool; its connection opens at bootstrap. The models
   * are checked here, so a wrong class fails at once.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options`, `leyyo.orm.attached`,
   * `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`, and the errors of the model builder.
   */
  attach(): OrmSequelize {
    this.assertOpen();
    const given = this.assertGiven(this._given, 'configure');
    const models = this.assertGiven(this._models, 'models');
    for (const model of models) {
      sequelizeModels.definition(model);
    }
    return this.finish(
      () =>
        new OrmSequelize(this.name, {
          ...given,
          models,
          hook: this._hook,
          native: this._native ?? {},
          search: this._search,
        }),
    );
  }
}

/**
 * Sequelize on a SQL database of a type: `OrmSequelize.create().configure('postgres')
 * .models(User, Order).attach()`. The models are defined with `define()` from their `@Field`s;
 * the connection's settings are the ones of the type's SQL driver, and Sequelize opens a pool of
 * its own, since it takes no outside pool.
 */
export class OrmSequelize {
  /** The name of the instance, unique among the Sequelize instances of the process. */
  readonly name: string;
  /** The database type, e.g. `postgres`. */
  readonly type: OrmSequelizeType;
  private readonly _given: OrmSequelizeGiven;
  private _native: Sequelize | undefined;
  /** The driver of the type, never opened: it maps the errors of its library (`mapError`). */
  private _errors: SqlBase | undefined;
  private readonly _listings = new Map<AnyClass, OrmListing<SequelizeRow>>();
  private readonly _opening = createOrmOpening();
  /** Lets the file of a SQLite database go. */
  private _letGo: (() => void) | undefined;

  /** The setup of a Sequelize instance. */
  static create(name?: string): OrmSequelizeSetup {
    return new OrmSequelizeSetup(name);
  }

  /** Created by `OrmSequelizeSetup.attach()`; never call it yourself. */
  constructor(name: string, given: OrmSequelizeGiven) {
    this.name = name;
    this.type = given.type;
    this._given = given;
    // Options given in code are checked at attach; a config section when it is read (at start).
    if (given.options !== undefined) {
      this._checkTransport(given.options);
    }
  }

  /**
   * The Sequelize instance, open after bootstrap.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get native(): Sequelize {
    if (this._native === undefined) {
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        `The connection of the Sequelize instance "${this.name}" is known once the application starts`,
        {
          kind: 'sequelize',
          name: this.name,
          hint: 'OrmSequelizeHost opens the connection and defines the models at bootstrap; before it, native and model(...) have nothing to give.',
          fix: 'Read native or model(...) in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
        },
      );
    }
    return this._native;
  }

  /**
   * The model of a class given to `.models(...)`.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap,
   * `leyyo.orm.sequelize.unknown-model`.
   */
  model<T extends object>(cls: abstract new (...args: never[]) => T): ModelStatic<Model & T> {
    const name = sequelizeModels.nameOf(cls);
    if (!this.native.isDefined(name)) {
      throw new DeveloperError(
        'leyyo.orm.sequelize.unknown-model',
        `${name} is not a model of the Sequelize instance "${this.name}"`,
        {
          name: this.name,
          model: name,
          hint: 'The connection of an instance defines only the model classes given to its .models(...).',
          fix: `Add the class to .models(...) of the "${this.name}" setup, or use the instance that has it: sequelizes.get('other-name').`,
        },
      );
    }
    return this.native.model(name) as ModelStatic<Model & T>;
  }

  /** The health check of the connection: `SELECT 1`. */
  async ping(): Promise<void> {
    await this.native.query(this._given.entry.pingSql);
  }

  /**
   * Reads the connection's settings from the type's SQL driver, defines the models and their
   * associations and opens the connection. `OrmSequelizeHost` calls it at bootstrap, after the
   * config is loaded. A call while one runs waits for it (one connection is opened); a failed one
   * leaves nothing open.
   * @throws {DeveloperError} `leyyo.orm.sequelize.missing-driver`, the errors of the driver's
   * config, and Sequelize's errors of the connect.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    await this._opening.run(() => this._open(signal));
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
      setting: `${prefix}_SSL, the dialectOptions of .native(...), or ${prefix}_INSECURE_REASON`,
    });
  }

  /** Opens the connection; on a failure after it was made, it is closed again. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    const context = { kind: 'sequelize', name: this.name };
    const { type, entry, options } = this._given;
    // Built only to read its settings and to map the errors of its library; it is never opened.
    const built = await ormSqlType.build(entry, { name: this.name, type, options }, SQL_TYPE);
    this._errors = built;
    const settings = await ormSqlType.timeoutsOf(built.$leyyo.options());
    if (options === undefined) {
      this._checkTransport(settings);
    }
    const library = await entry.libraryOf?.(settings, this._given.native);
    const sequelize = new Sequelize({
      logging: false,
      ...this._given.native,
      ...entry.optionsOf(settings, this._given.native),
      ...(library === undefined ? {} : { dialectModule: library as object }),
    });
    const afterConnect = entry.afterConnectOf?.(settings, sequelize);
    if (afterConnect !== undefined) {
      sequelize.addHook('afterConnect', 'leyyo.orm.sequelize.statement-timeout', afterConnect);
    }
    entry.prepare?.(sequelize, settings, this._given.native);
    // Schema work takes as long as the tables are large.
    const sync = sequelize.sync.bind(sequelize);
    sequelize.sync = (syncOptions) => ormLimitLift.run(() => sync(syncOptions));
    this._measure(sequelize);
    for (const cls of this._given.models) {
      const definition = sequelizeModels.definition(cls);
      const {
        name,
        attributes,
        options: modelOptions,
      } = this._given.hook === undefined ? definition : this._given.hook(definition, cls);
      sequelize.define(name, attributes, modelOptions);
    }
    try {
      const owner = `the Sequelize instance ${this.name}`;
      this._letGo = await entry.holdOf?.(owner, settings, this._given.native);
      for (const cls of this._given.models) {
        sequelizeModels.associate(sequelize, cls);
      }
      await this._opening.within(signal, context, { run: () => sequelize.authenticate() });
      this._native = sequelize;
      await this._opening.within(signal, context, { run: () => this._attachSearch() });
    } catch (e) {
      this._native = undefined;
      await this._opening.cleaned(signal, context, () => sequelize.close());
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
   * Hands every query to `ormSequelizeMetrics`, by its first keyword: `query` of the instance, the
   * way of every model operation, is timed, failed queries too.
   */
  private _measure(sequelize: Sequelize): void {
    const connection = this.name;
    const query = sequelize.query.bind(sequelize) as (...args: unknown[]) => Promise<unknown>;
    const measured = async (...args: unknown[]): Promise<unknown> => {
      const [sql] = args;
      const text =
        typeof sql === 'string' ? sql : ((sql as { query?: string } | undefined)?.query ?? '');
      const statement = OrmMetricsImpl.statementOf(text);
      const startedAt = performance.now();
      try {
        const result = await query(...args);
        ormSequelizeMetrics.executed(
          connection,
          statement,
          'ok',
          (performance.now() - startedAt) / 1000,
        );
        return result;
      } catch (e) {
        ormSequelizeMetrics.executed(
          connection,
          statement,
          'error',
          (performance.now() - startedAt) / 1000,
        );
        throw e;
      }
    };
    Object.defineProperty(sequelize, 'query', {
      value: measured,
      configurable: true,
      writable: true,
    });
  }

  /**
   * The error of leyyo for an error this instance's ORM threw (`ormErrorMapper.map`): a taken
   * unique key is `SqlDuplicateError` (409), a foreign key or not-null failure
   * `SqlIntegrityError`, a deadlock `SqlDeadlockError`, a lost connection `SqlUnavailableError`
   * (`SqlConstraintError` for both on an older `@leyyo/sql`); any other error is returned as it
   * is. Sequelize's own code catches its error classes (`findOrCreate` waits for
   * `UniqueConstraintError`), so they are not replaced inside it; the application maps them:
   * `throw sequelize.mapError(e)`, or in its error handler.
   * `op` names the call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, SQL_ERRORS, this._errors, {
      connection: this._errors?.name ?? this.name,
      driver: 'sequelize',
      op,
    });
  }

  /** Closes the connection; an opening that runs is waited for, then closed. */
  async close(): Promise<void> {
    await this._opening.settled();
    const sequelize = this._native;
    this._native = undefined;
    await sequelize?.close();
    this._freeFile();
  }

  /**
   * The listing of a model class: its lookups and its search index.
   * @throws {DeveloperError} `leyyo.orm.sequelize.unknown-model`, and the errors of `OrmListing`.
   */
  listing(cls: AnyClass): OrmListing<SequelizeRow> {
    let listing = this._listings.get(cls);
    if (listing === undefined) {
      if (!this._given.models.includes(cls)) {
        throw new DeveloperError(
          'leyyo.orm.sequelize.unknown-model',
          `${cls.name} is not a model of the Sequelize instance "${this.name}"`,
          {
            name: this.name,
            model: cls.name,
            hint: 'An instance lists and searches only the model classes given to its .models(...).',
            fix: `Add ${cls.name} to .models(...) of the "${this.name}" setup, or use the instance that has it: sequelizes.get('other-name').`,
          },
        );
      }
      const key = sequelizeModels.primaryOf(cls);
      const model = (): ModelStatic<SequelizeRow> =>
        this.native.model(sequelizeModels.nameOf(cls)) as ModelStatic<SequelizeRow>;
      listing = new OrmListing<SequelizeRow>(
        cls,
        {
          byIds: (ids) => model().findAll({ where: { [key]: { [Op.in]: [...ids] } } }),
          page: async (offset, limit) => {
            const { rows, count } = await model().findAndCountAll({
              order: [[key, 'ASC']],
              offset,
              limit,
            });
            return { rows, total: count };
          },
        },
        key,
        sequelizeMeta.primaryKey(cls, key)?.generated === 'uuid' ? 'uuid' : undefined,
      );
      this._listings.set(cls, listing);
    }
    return listing;
  }

  /** A page of lookups of a model (`g:pag.5.1`); a query searches its `high` and `middle` texts. */
  lookups(cls: AnyClass, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(cls).lookups(request);
  }

  /** The lookups of the ids of a model, in their order. */
  lookupsOf(cls: AnyClass, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(cls).lookupsOf(ids);
  }

  /** The rows of a model that match a search of its index. */
  search<T extends object>(
    cls: abstract new (...args: never[]) => T,
    request: SearchRequest,
  ): Promise<OrmPage<Model & T>> {
    return this.listing(cls).search(request) as unknown as Promise<OrmPage<Model & T>>;
  }

  /** Writes every row of a model into its index again; returns how many. */
  reindex(cls: AnyClass): Promise<number> {
    return this.listing(cls).reindex();
  }

  /**
   * Uses the engine of `.search(...)` for the models with a search index, and adds the hooks that
   * keep them current: created, saved and destroyed rows, and the rows of `bulkCreate`.
   * `update` and `destroy` by a condition (without `individualHooks`) give no rows and are not
   * seen; `reindex` covers them.
   */
  private async _attachSearch(): Promise<void> {
    const ref = this._given.search;
    if (ref === undefined) {
      return;
    }
    const engine = await ormSearchEngines.resolve(ref);
    for (const cls of this._given.models) {
      const listing = this.listing(cls);
      if (listing.index === undefined) {
        continue;
      }
      await listing.attachSearch(engine);
      const model = this.native.model(sequelizeModels.nameOf(cls));
      const key = sequelizeModels.primaryOf(cls);
      // Inside a transaction the index writes wait for its commit (and are dropped when it rolls
      // back); a failure of the engine is logged, never thrown to the writer.
      const later = (
        options: { transaction?: Transaction | null } | undefined,
        work: (l: OrmListing<SequelizeRow>) => Promise<void>,
      ): Promise<void> => {
        const transaction = options?.transaction;
        if (transaction === undefined || transaction === null) {
          return listing.keepIndexed(work);
        }
        transaction.afterCommit(() => listing.keepIndexed(work));
        return Promise.resolve();
      };
      model.addHook('afterSave', (row: Model, options: { transaction?: Transaction | null }) =>
        later(options, (l) => l.indexRows([row as SequelizeRow])),
      );
      model.addHook(
        'afterBulkCreate',
        (rows: readonly Model[], options: { transaction?: Transaction | null }) =>
          later(options, (l) => l.indexRows(rows as SequelizeRow[])),
      );
      model.addHook('afterDestroy', (row: Model, options: { transaction?: Transaction | null }) => {
        const id = row.get(key);
        return typeof id === 'string' || typeof id === 'number'
          ? later(options, (l) => l.removeIds([String(id)]))
          : Promise.resolve();
      });
    }
  }
}
