import { connections, DeveloperError, type AnyClass } from '@leyyo/core';
import type { DisplayLookup } from '@leyyo/entity-types';
import {
  createOrmOpening,
  createOrmPool,
  OrmListing,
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
import { sqls, type SqlBase, type SqlServerOptions } from '@leyyo/sql';
import * as leyyoSql from '@leyyo/sql';
import { SqlKyselyJoinDialect, sqlKyselyTypes, type SqlKyselyType } from '@leyyo/sql-kysely';
import type { SqlMssqlOptions } from '@leyyo/sql-mssql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import type { SqlOracleOptions } from '@leyyo/sql-oracle';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import type { SqlSqliteOptions } from '@leyyo/sql-sqlite';
import { mikroormMeta } from './decorators.ts';
import { measuredDialect, measuredLoggerFactory } from './measured.ts';
import {
  DefaultLogger,
  EntitySchema,
  MikroORM,
  type EntityManager,
  type EventArgs,
  type EventSubscriber,
  type LoggerOptions,
  type Options,
} from '@mikro-orm/core';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { mikroormSchemas, type MikroormSchemaMetadata } from './entity-schema.ts';

/** The database types a MikroORM instance runs on, with the options of their SQL driver. */
export interface OrmMikroormTypes {
  postgres: SqlPostgresOptions;
  mysql: SqlMysqlOptions;
  mssql: SqlMssqlOptions;
  oracle: SqlOracleOptions;
  sqlite: SqlSqliteOptions;
}

/** A database type of `OrmMikroormTypes`. */
export type OrmMikroormType = Extract<keyof OrmMikroormTypes, string>;

/** An entity of `.entities(...)`: a class with `@MikroormEntity`, or an `EntitySchema` by hand. */
export type OrmMikroormEntitySource = AnyClass | EntitySchema;

/**
 * What `.schema(...)` takes: called with the metadata of the entity schema of every class before
 * the schema is made, returning the metadata to use.
 */
export type OrmMikroormSchemaHook = (
  metadata: MikroormSchemaMetadata,
  cls: AnyClass,
) => MikroormSchemaMetadata;

/**
 * What `.native(...)` takes: MikroORM's own options (`debug`, `logger`, `subscribers`, `filters`,
 * `migrations`, ...), without what the connection and the entities own.
 */
export type OrmMikroormNative = Partial<
  Omit<
    Options,
    | 'driver'
    | 'driverOptions'
    | 'entities'
    | 'entitiesTs'
    | 'dbName'
    | 'host'
    | 'port'
    | 'user'
    | 'password'
    | 'clientUrl'
  >
>;

/**
 * A database type: its SQL driver package, MikroORM's driver class, and how MikroORM connects.
 * `dialect` names the type of `@leyyo/sql-kysely` whose dialect runs on the leyyo driver's own
 * client (shared or opened by the instance); `optionsFrom` gives MikroORM the driver's settings, for
 * a type whose MikroORM driver takes no outside pool of the leyyo driver's library.
 */
type OrmMikroormTypeEntry = {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmSqlDriver<SqlBase>>;
  /** MikroORM's driver class, for the settings of a type with a pool of its own. */
  readonly driver: (settings: object) => Promise<Options['driver']>;
} & (
  | { readonly dialect: SqlKyselyType; readonly optionsFrom?: never }
  | {
      readonly optionsFrom: (settings: object, native: OrmMikroormNative) => Partial<Options>;
      readonly dialect?: never;
    }
);

/** The error classes of `@leyyo/sql` the errors of the ORM map to. */
const SQL_ERRORS = ormErrorMapper.sqlClassesOf(leyyoSql);

/** The adapter's errors about its database types, for `ormSqlType`. */
const SQL_TYPE: OrmSqlTypeAsker = {
  unknownType: (type, known) =>
    new DeveloperError(
      'leyyo.orm.mikroorm.unknown-type',
      `No MikroORM database type "${type}"; known: ${known.join(', ')}`,
      {
        type,
        known,
        hint: 'Each type maps to a SQL driver of leyyo and a MikroORM driver; only the listed types have one.',
        fix: `Use one of the known types: OrmMikroorm.create().configure('${known[0] ?? 'postgres'}').entities(...).`,
      },
    ),
  missingDriver: (name, type, packageName, reason) =>
    new DeveloperError(
      'leyyo.orm.mikroorm.missing-driver',
      `The MikroORM type ${type} needs ${packageName}; install it`,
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

const TYPES: Readonly<Record<OrmMikroormType, OrmMikroormTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    driver: () => Promise.resolve(PostgreSqlDriver),
    dialect: 'postgres',
  },
  mysql: {
    packageName: '@leyyo/sql-mysql',
    config: 'leyyo.sql.mysql.SqlMysqlConfig',
    load: async () => (await import('@leyyo/sql-mysql')).SqlMysql,
    driver: async () => (await import('@mikro-orm/mysql')).MySqlDriver,
    dialect: 'mysql',
  },
  sqlite: {
    packageName: '@leyyo/sql-sqlite',
    config: 'leyyo.sql.sqlite.SqlSqliteConfig',
    load: async () => (await import('@leyyo/sql-sqlite')).SqlSqlite,
    // The driver of `@mikro-orm/sql` for any SQLite dialect; `@mikro-orm/sqlite` is better-sqlite3.
    driver: async () => (await import('@mikro-orm/sql')).SqliteDriver,
    dialect: 'sqlite',
  },
  mssql: {
    packageName: '@leyyo/sql-mssql',
    config: 'leyyo.sql.mssql.SqlMssqlConfig',
    load: async () => (await import('@leyyo/sql-mssql')).SqlMssql,
    driver: async () => (await import('@mikro-orm/mssql')).MsSqlDriver,
    // MikroORM's SQL Server driver runs on tedious, not on the `mssql` pool of the leyyo driver;
    // `driverOptions` reach tedious (`connectTimeout`, `requestTimeout` of every statement), the
    // pool is tarn's (`acquireTimeoutMillis`, its wait for a free connection). MikroORM turns the
    // encryption off when nothing is said, so it is always said.
    optionsFrom: (settings, native) => {
      const o = settings as SqlServerOptions;
      return {
        host: o.host,
        ...(o.port === undefined ? {} : { port: o.port }),
        user: o.user,
        ...(o.password === undefined ? {} : { password: o.password }),
        dbName: o.database,
        ...(o.pool === undefined
          ? {}
          : {
              pool: {
                ...native.pool,
                ...(o.pool.min === undefined ? {} : { min: o.pool.min }),
                ...(o.pool.max === undefined ? {} : { max: o.pool.max }),
                ...(o.pool.acquireTimeoutMs === undefined
                  ? {}
                  : { acquireTimeoutMillis: o.pool.acquireTimeoutMs }),
              },
            }),
        driverOptions: {
          options: {
            ...ormSqlType.mssqlOf(o).options,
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
    driver: async (settings) => {
      const { statementTimeoutMs, database } = settings as SqlServerOptions;
      return statementTimeoutMs === undefined
        ? (await import('@mikro-orm/oracledb')).OracleDriver
        : (await import('./oracle-driver.ts')).limitedOracleDriver(statementTimeoutMs, database);
    },
    // MikroORM's Oracle connection makes its own node-oracledb pool and sets the schema of every
    // session itself, so it takes no outside pool. To MikroORM the "database" of Oracle is a
    // schema, the one of the user; the leyyo driver's `database` is the service of the address.
    optionsFrom: (settings, native) => {
      const o = settings as SqlServerOptions;
      const own = native.onCreateConnection;
      const statementTimeoutMs = o.statementTimeoutMs;
      return {
        clientUrl: oracleConnectString(o),
        user: oracleUser(o.user),
        ...(o.password === undefined ? {} : { password: o.password }),
        dbName: oracleSchema(o.user),
        ...(o.pool === undefined
          ? {}
          : {
              pool: {
                ...native.pool,
                ...(o.pool.min === undefined ? {} : { min: o.pool.min }),
                ...(o.pool.max === undefined ? {} : { max: o.pool.max }),
              },
            }),
        // node-oracledb's pool options: the wait for a session of the pool is `queueTimeout`.
        driverOptions: {
          ...(o.connectTimeoutMs === undefined
            ? {}
            : { connectTimeout: Math.ceil(o.connectTimeoutMs / 1000) }),
          ...(o.pool?.acquireTimeoutMs === undefined
            ? {}
            : { queueTimeout: o.pool.acquireTimeoutMs }),
        },
        // The limit of every statement is the call timeout of the session, set when it opens.
        ...(statementTimeoutMs === undefined
          ? {}
          : {
              onCreateConnection: async (connection: unknown) => {
                (connection as { callTimeout: number }).callTimeout = statementTimeoutMs;
                await own?.(connection);
              },
            }),
      };
    },
  },
};

/**
 * The address of an Oracle service as node-oracledb takes it (Easy Connect), over TLS (`tcps`)
 * where the SQL drivers of leyyo turn it on (`ormSqlType.isTlsOn`). It always has its protocol:
 * MikroORM also reads the address as a URL, which an address starting with an IP is not.
 */
function oracleConnectString(o: SqlServerOptions): string {
  const port = o.port === undefined ? '' : `:${String(o.port)}`;
  return `${ormSqlType.isTlsOn(o) ? 'tcps' : 'tcp'}://${o.host}${port}/${o.database}`;
}

/**
 * The user as MikroORM takes it: it quotes a plain name as it is written, which Oracle then reads
 * with its case, while the leyyo driver's user is a plain Oracle name (`leyyo` is `LEYYO`). A user
 * already in double quotes stays as it is.
 */
function oracleUser(user: string): string {
  return user.startsWith('"') ? user : `"${user.toUpperCase()}"`;
}

/** The schema of a user: its name as Oracle keeps it. */
function oracleSchema(user: string): string {
  return user.startsWith('"') ? user.slice(1, -1) : user.toUpperCase();
}

/** What the setup gives the instance. */
interface OrmMikroormGiven {
  readonly type: OrmMikroormType;
  readonly entry: OrmMikroormTypeEntry;
  readonly options: object | undefined;
  readonly entities: readonly OrmMikroormEntitySource[];
  readonly hook: OrmMikroormSchemaHook | undefined;
  readonly native: OrmMikroormNative;
  readonly search: OrmSearchRef | undefined;
}

/** An entity as the listing reads it. */
type MikroormRow = Record<string, unknown>;

/** The MikroORM instances of the process: `mikroorms.get('reports')`. */
export const mikroorms: OrmPool<OrmMikroorm> = createOrmPool<OrmMikroorm>('mikroorm');

/**
 * The setup of a MikroORM instance: `.configure(type, options?)` and `.entities(...)` (required),
 * `.schema(...)`, `.native(...)` and `.search(...)` (optional), `.attach()`. Each method is called
 * at most once; a setup is attached once, and one left without `.attach()` is attached at the start.
 */
export class OrmMikroormSetup extends OrmSetup<OrmMikroorm> {
  private _given:
    { type: OrmMikroormType; entry: OrmMikroormTypeEntry; options: object | undefined } | undefined;
  private _entities: readonly OrmMikroormEntitySource[] | undefined;
  private _hook: OrmMikroormSchemaHook | undefined;
  private _native: OrmMikroormNative | undefined;
  private _search: OrmSearchRef | undefined;

  /** Takes the name given to `create`. */
  constructor(name: string | undefined) {
    super(mikroorms, name);
  }

  /**
   * The database type and the options of its SQL driver. Without options the driver's config is
   * read at bootstrap (`.configure('postgres')` reads `SQL_POSTGRES_*`, an instance named
   * `reports` `SQL_POSTGRES_REPORTS_*`).
   * @throws {DeveloperError} `leyyo.orm.mikroorm.unknown-type`, `leyyo.orm.repeated-option`,
   * `leyyo.orm.attached`.
   */
  configure<T extends OrmMikroormType>(type: T, options?: OrmMikroormTypes[T]): this {
    this.assertOpen();
    this.assertOnce(this._given, 'configure');
    const entry = ormSqlType.entryOf(TYPES, type, SQL_TYPE);
    this._given = { type, entry, options };
    return this;
  }

  /**
   * The entities of the instance: classes with `@MikroormEntity`, or `EntitySchema`s by hand.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.no-entities` for an empty list,
   * `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  entities(...entities: OrmMikroormEntitySource[]): this {
    this.assertOpen();
    this.assertOnce(this._entities, 'entities');
    if (entities.length === 0) {
      throw new DeveloperError(
        'leyyo.orm.mikroorm.no-entities',
        `.entities(...) of the MikroORM setup "${this.name}" needs an entity`,
        {
          name: this.name,
          hint: 'MikroORM starts only with its entities; an empty list leaves it without metadata.',
          fix: 'Pass the entity classes (with @MikroormEntity) or EntitySchemas: .entities(Book, Author).',
        },
      );
    }
    this._entities = entities;
    return this;
  }

  /**
   * A function that changes the metadata of the entity schema of every class before the schema is
   * made.
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  schema(hook: OrmMikroormSchemaHook): this {
    this.assertOpen();
    this.assertOnce(this._hook, 'schema');
    this._hook = hook;
    return this;
  }

  /**
   * MikroORM's own options (`debug`, `subscribers`, `filters`, ...).
   * @throws {DeveloperError} `leyyo.orm.repeated-option`, `leyyo.orm.attached`.
   */
  native(options: OrmMikroormNative): this {
    this.assertOpen();
    this.assertOnce(this._native, 'native');
    this._native = options;
    return this;
  }

  /**
   * The engine of `@leyyo/search` the entities with `@Search` fields are indexed in: its name in
   * `searches` or the engine. Created, updated and deleted entities are written into it by a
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
   * Creates the instance and adds it to the pool; MikroORM starts at bootstrap. The entity schemas
   * of the classes are checked here, so a wrong class fails at once.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`, `leyyo.orm.missing-options`, `leyyo.orm.attached`,
   * `leyyo.orm.invalid-name`, `leyyo.orm.duplicate-name`, `leyyo.core.transport.refused` and
   * `leyyo.core.transport.no-reason` for `mssql` and `oracle`, and the errors of the schema builder.
   */
  attach(): OrmMikroorm {
    this.assertOpen();
    const given = this.assertGiven(this._given, 'configure');
    const entities = this.assertGiven(this._entities, 'entities');
    for (const entity of entities) {
      if (typeof entity === 'function') {
        mikroormSchemas.metadata(entity);
      }
    }
    return this.finish(
      () =>
        new OrmMikroorm(this.name, {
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
 * MikroORM on a SQL database of a type: `OrmMikroorm.create().configure('postgres')
 * .entities(User, Order).attach()`. At bootstrap it opens a connection of the type's SQL driver,
 * or shares an attached one with the same parameters, and MikroORM runs on its pool through a
 * Kysely dialect; MikroORM's close never ends a shared pool.
 */
export class OrmMikroorm {
  /** The name of the instance, unique among the MikroORM instances of the process. */
  readonly name: string;
  /** The database type, e.g. `postgres`. */
  readonly type: OrmMikroormType;
  private readonly _given: OrmMikroormGiven;
  private _database: SqlBase | undefined;
  private _isOwned = false;
  private _native: MikroORM | undefined;
  private readonly _listings = new Map<AnyClass, OrmListing<MikroormRow>>();
  private readonly _opening = createOrmOpening();

  /** The setup of a MikroORM instance. */
  static create(name?: string): OrmMikroormSetup {
    return new OrmMikroormSetup(name);
  }

  /** Created by `OrmMikroormSetup.attach()`; never call it yourself. */
  constructor(name: string, given: OrmMikroormGiven) {
    this.name = name;
    this.type = given.type;
    this._given = given;
    // Options given in code are checked at attach; a config section when it is read (at start).
    if (given.options !== undefined) {
      this._checkTransport(given.options);
    }
  }

  /**
   * The SQL connection of the instance: its own, or the attached one it shares; not on a type whose
   * MikroORM driver opens its own pool (`mssql`, `oracle`).
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap,
   * `leyyo.orm.mikroorm.own-pool` on a type whose MikroORM driver opens its own pool.
   */
  get database(): SqlBase {
    if (this._database === undefined) {
      if (this._native !== undefined) {
        throw new DeveloperError(
          'leyyo.orm.mikroorm.own-pool',
          `MikroORM opens a pool of its own on the type ${this.type} of "${this.name}"; there is no leyyo SQL connection`,
          {
            name: this.name,
            type: this.type,
            hint: "On this type MikroORM's driver opens its own pool, not one of the leyyo SQL driver, so database has nothing to give.",
            fix: 'Run queries through native (the MikroORM instance, e.g. native.em.fork()), or use a type that shares the leyyo connection (postgres, mysql, sqlite).',
          },
        );
      }
      throw this._notResolved();
    }
    return this._database;
  }

  /**
   * The health check: a ping of the SQL connection, or `SELECT 1` through MikroORM (`FROM DUAL` on
   * Oracle).
   */
  async ping(): Promise<void> {
    if (this._database !== undefined) {
      await this._database.ping();
      return;
    }
    await this.fork()
      .getConnection()
      .execute(this.type === 'oracle' ? 'SELECT 1 FROM DUAL' : 'SELECT 1');
  }

  /** Whether the instance opened its connection itself, instead of sharing an attached one. */
  get isOwned(): boolean {
    return this._isOwned;
  }

  /**
   * The MikroORM instance, started at bootstrap.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get native(): MikroORM {
    if (this._native === undefined) {
      throw this._notResolved();
    }
    return this._native;
  }

  /**
   * A new entity manager for a unit of work (MikroORM's identity map is per manager): use one per
   * request or job, never the global one.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  fork(): EntityManager {
    return this.native.em.fork();
  }

  /**
   * Opens or shares the connection and starts MikroORM. `OrmMikroormHost` calls it at bootstrap,
   * after the config is loaded.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.missing-driver`, `leyyo.orm.ambiguous-share`,
   * the errors of the driver's config and connect, and MikroORM's errors of its start. A call
   * while one runs waits for it (one connection is opened); a failed one leaves nothing open.
   */
  async resolve(signal?: AbortSignal): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    await this._opening.run(async () => {
      try {
        await this._open(signal);
      } catch (e) {
        await this._opening.cleaned(signal, { kind: 'mikroorm', name: this.name }, () =>
          this._forget(),
        );
        throw e;
      }
    });
  }

  /**
   * Reports the pool MikroORM opens itself (`mssql`, `oracle`) to the transport policy of
   * `@leyyo/core` (common-1660): off loopback it goes with TLS and the certificate verified unless
   * the SQL driver's options have `insecure: { reason }`. On the other types MikroORM runs on the
   * leyyo driver's connection, which reports itself.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(settings: object): void {
    if (this._given.entry.dialect !== undefined) {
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

  /** Opens or shares the connection and starts MikroORM. */
  private async _open(signal: AbortSignal | undefined): Promise<void> {
    if (this._native !== undefined) {
      return;
    }
    // Set again by this opening: the value of a closed instance stays readable until then.
    this._isOwned = false;
    const context = { kind: 'mikroorm', name: this.name };
    const { type, entry, options } = this._given;
    const own = await ormSqlType.build(entry, { name: this.name, type, options }, SQL_TYPE);
    let connect: Partial<Options>;
    let settings: object = {};
    if (entry.dialect === undefined) {
      // Built only to read its settings; MikroORM opens the pool.
      settings = await ormSqlType.timeoutsOf(own.$leyyo.options());
      if (options === undefined) {
        this._checkTransport(settings);
      }
      connect = entry.optionsFrom(settings, this._given.native);
      this._isOwned = true;
    } else {
      const shared = ormShare.find(own, sqls.list(), context);
      const database = shared ?? own;
      this._database = database;
      if (shared === undefined) {
        this._isOwned = true;
        await this._opening.within(signal, context, {
          run: () => own.connect(signal),
          drop: () => own.close(),
        });
      } else {
        // MikroORM starts on the client of the connection, so a shared one is needed open, an
        // optional one too.
        const connection = connections.find('sql', shared.name);
        await this._opening.within(signal, context, {
          run: () => connection?.ensureOpen() ?? shared.connect(),
        });
      }
      if (entry.dialect === 'postgres') {
        ormPgSilence.watchPool(database.native as object);
      }
      const kyselyType = sqlKyselyTypes.find(entry.dialect);
      const plain = kyselyType?.dialectOf(database);
      // On a type that joins, MikroORM follows the open transaction of the running call
      // (`@Transactional`, `database.transaction(...)`): its own transactions inside are savepoints.
      const dialect =
        plain !== undefined && kyselyType?.isJoining === true
          ? new SqlKyselyJoinDialect(plain, database)
          : plain;
      if (dialect === undefined) {
        throw new DeveloperError(
          'leyyo.orm.mikroorm.missing-dialect',
          `No Kysely dialect of ${type} for the MikroORM instance "${this.name}"`,
          {
            name: this.name,
            type,
            hint: 'Each shared type runs on a dialect that @leyyo/sql-kysely registers itself; an application cannot remove it.',
            fix: 'Raise @leyyo/sql-kysely to the latest version (leyyo update); if it persists, this is a bug of leyyo; report it with the stack.',
          },
        );
      }
      connect = {
        dbName:
          (database.$leyyo.options() as { database?: string; file?: string }).database ??
          (database.$leyyo.options() as { file?: string }).file ??
          '',
        // A factory: MikroORM merges an object given here and would lose the dialect's prototype.
        driverOptions: () => measuredDialect(dialect, this.name),
      };
    }
    const engine =
      this._given.search === undefined
        ? undefined
        : await ormSearchEngines.resolve(this._given.search);
    const subscribers = engine === undefined ? [] : await this._attachSearch(engine);
    const native = this._given.native;
    const init = {
      ...native,
      // A type on its own pool is measured through MikroORM's logger; the others by their dialect.
      ...(entry.dialect === undefined
        ? {
            loggerFactory: measuredLoggerFactory(
              native.loggerFactory ?? ((o: LoggerOptions) => DefaultLogger.create(o)),
              this.name,
            ),
          }
        : {}),
      ...connect,
      driver: await entry.driver(settings),
      entities: this._entities(),
      subscribers: [...(native.subscribers ?? []), ...subscribers],
    } as Options;
    this._native = await this._opening.within(signal, context, {
      run: () => MikroORM.init(init),
      drop: (late) => late.close(true),
    });
  }

  /**
   * The error of leyyo for an error this instance's ORM threw (`ormErrorMapper.map`): a taken
   * unique key is `SqlDuplicateError` (409), a foreign key or not-null failure
   * `SqlIntegrityError`, a deadlock `SqlDeadlockError`, a lost connection `SqlUnavailableError`
   * (`SqlConstraintError` for both on an older `@leyyo/sql`); any other error is returned as it
   * is. MikroORM turns every error of the driver into its own exception and has no hook to
   * replace it, so the application maps them: `throw mikroorm.mapError(e)`, or in its error
   * handler.
   * `op` names the call in the message (`execute` by default).
   */
  mapError(e: unknown, op = 'execute'): unknown {
    return ormErrorMapper.map(e, SQL_ERRORS, this._database, {
      connection: this._database?.name ?? this.name,
      driver: 'mikroorm',
      op,
    });
  }

  /**
   * Closes MikroORM and the connection the instance owns; a shared connection is closed by its
   * own lifecycle.
   */
  async close(): Promise<void> {
    await this._opening.settled();
    await this._forget();
  }

  /**
   * Closes MikroORM and the connection the instance owns and forgets them, so a next `resolve`
   * opens them again; a failing MikroORM close still closes the connection.
   */
  private async _forget(): Promise<void> {
    const native = this._native;
    const database = this._isOwned ? this._database : undefined;
    this._native = undefined;
    this._database = undefined;
    try {
      await native?.close();
    } finally {
      await database?.close();
    }
  }

  /**
   * The listing of an entity class given to `.entities(...)`: its lookups and its search index.
   * @throws {DeveloperError} `leyyo.orm.mikroorm.unknown-entity`, and the errors of `OrmListing`.
   */
  listing(cls: AnyClass): OrmListing<MikroormRow> {
    let listing = this._listings.get(cls);
    if (listing === undefined) {
      if (!this._given.entities.includes(cls)) {
        throw new DeveloperError(
          'leyyo.orm.mikroorm.unknown-entity',
          `${cls.name} is not an entity of the MikroORM instance "${this.name}"`,
          {
            name: this.name,
            entity: cls.name,
            hint: 'An instance lists and searches only the entity classes given to its .entities(...).',
            fix: `Add ${cls.name} to .entities(...) of the "${this.name}" setup, or use the instance that has it: mikroorms.get('other-name').`,
          },
        );
      }
      const key = mikroormSchemas.primaryOf(cls);
      listing = new OrmListing<MikroormRow>(
        cls,
        {
          byIds: (ids) => this.fork().find<MikroormRow>(cls, { [key]: { $in: [...ids] } }),
          page: async (offset, limit) => {
            const [rows, total] = await this.fork().findAndCount<MikroormRow>(
              cls,
              {},
              { orderBy: { [key]: 'asc' }, offset, limit },
            );
            return { rows, total };
          },
        },
        key,
        mikroormMeta.primaryKey(cls, key)?.generated === 'uuid' ? 'uuid' : undefined,
      );
      this._listings.set(cls, listing);
    }
    return listing;
  }

  /** A page of lookups of an entity (`g:pag.5.1`); a query searches its `high` and `middle` texts. */
  lookups(cls: AnyClass, request?: OrmLookupRequest): Promise<OrmPage<DisplayLookup>> {
    return this.listing(cls).lookups(request);
  }

  /** The lookups of the ids of an entity, in their order. */
  lookupsOf(cls: AnyClass, ids: readonly string[]): Promise<DisplayLookup[]> {
    return this.listing(cls).lookupsOf(ids);
  }

  /** The entities that match a search of their index. */
  search<T extends object>(
    cls: abstract new (...args: never[]) => T,
    request: SearchRequest,
  ): Promise<OrmPage<T>> {
    return this.listing(cls).search(request) as Promise<OrmPage<T>>;
  }

  /** Writes every row of an entity into its index again; returns how many. */
  reindex(cls: AnyClass): Promise<number> {
    return this.listing(cls).reindex();
  }

  /**
   * Uses the engine for the entities with a search index, and returns the subscriber that keeps
   * them current: created and updated entities are written, deleted ones removed. Writes of the
   * query builder (`nativeUpdate`, `nativeDelete`) carry no entity and are not seen; `reindex`
   * covers them.
   */
  private async _attachSearch(
    engine: Awaited<ReturnType<typeof ormSearchEngines.resolve>>,
  ): Promise<EventSubscriber[]> {
    const byClass = new Map<unknown, OrmListing<MikroormRow>>();
    for (const entity of this._given.entities) {
      if (typeof entity === 'function') {
        const listing = this.listing(entity);
        if (listing.index !== undefined) {
          await listing.attachSearch(engine);
          byClass.set(entity, listing);
        }
      }
    }
    if (byClass.size === 0) {
      return [];
    }
    const listingOf = (args: EventArgs<object>): OrmListing<MikroormRow> | undefined =>
      byClass.get(args.entity.constructor);
    // A failure of the engine is logged, never thrown to the flush (the rows are written).
    // MikroORM runs these hooks inside the flush's transaction, before its commit: a rolled-back
    // row may reach the index, where reads leave it out as it has no row.
    const written = (args: EventArgs<object>): Promise<void> =>
      listingOf(args)?.keepIndexed((l) => l.indexRows([args.entity as MikroormRow])) ??
      Promise.resolve();
    return [
      {
        afterCreate: written,
        afterUpdate: written,
        afterUpsert: written,
        afterDelete: async (args: EventArgs<object>) => {
          const listing = listingOf(args);
          const id = (args.entity as MikroormRow)[
            mikroormSchemas.primaryOf(args.entity.constructor as AnyClass)
          ];
          if (listing !== undefined && (typeof id === 'string' || typeof id === 'number')) {
            await listing.keepIndexed((l) => l.removeIds([String(id)]));
          }
        },
      },
    ];
  }

  /** The entity schemas: built from the classes (through the hook), or given by hand. */
  private _entities(): EntitySchema[] {
    const { entities, hook } = this._given;
    return entities.map((entity) => {
      if (typeof entity !== 'function') {
        return entity;
      }
      return hook === undefined
        ? mikroormSchemas.of(entity)
        : new EntitySchema(hook(mikroormSchemas.metadata(entity), entity));
    });
  }

  private _notResolved(): DeveloperError {
    return new DeveloperError(
      'leyyo.orm.not-resolved',
      `The connection of the MikroORM instance "${this.name}" is known once the application starts`,
      {
        kind: 'mikroorm',
        name: this.name,
        hint: 'OrmMikroormHost opens or shares the connection at bootstrap; before it, database and native have nothing to give.',
        fix: 'Read database or native in a method that runs after bootstrap (a request handler, a lifecycle hook), not in a constructor or at import.',
      },
    );
  }
}
