import { isDeepStrictEqual } from 'node:util';
import { attachGuard, DeveloperError, logger } from '@leyyo/core';
import { createOrmPool, OrmSetup, type OrmPool } from '@leyyo/orm';
import { sqls, type SqlBase } from '@leyyo/sql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import { ormPrismaMetrics } from './metrics.ts';
import { PrismaPg } from '@prisma/adapter-pg';

/** The database types a Prisma instance runs on, with the options of their SQL driver. */
export interface OrmPrismaTypes {
  postgres: SqlPostgresOptions;
}

/** A database type of `OrmPrismaTypes`. */
export type OrmPrismaType = Extract<keyof OrmPrismaTypes, string>;

/** What the adapter gives the client class of the application: the driver adapter of Prisma. */
export interface OrmPrismaClientOptions {
  readonly adapter: PrismaPg;
}

/** What the adapter calls on a client: Prisma's own methods. */
export interface OrmPrismaClientLike {
  $disconnect(): Promise<void>;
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

/** How a SQL driver of a type is built: what the adapter needs of `@leyyo/sql`'s setups. */
interface OrmPrismaDriver {
  create(name: string): {
    configure(value: object | string): { readonly $leyyo: { build(): SqlBase } };
  };
}

/** A database type: its SQL driver package and how to make Prisma's adapter of a connection. */
interface OrmPrismaTypeEntry {
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  readonly load: () => Promise<OrmPrismaDriver>;
  readonly adapterOf: (database: SqlBase) => PrismaPg;
}

const TYPES: Readonly<Record<OrmPrismaType, OrmPrismaTypeEntry>> = {
  postgres: {
    packageName: '@leyyo/sql-postgres',
    config: 'leyyo.sql.postgres.SqlPostgresConfig',
    load: async () => (await import('@leyyo/sql-postgres')).SqlPostgres,
    // The pool stays the connection's: PrismaPg never ends a pool it was given.
    adapterOf: (database) =>
      new PrismaPg(database.native as ConstructorParameters<typeof PrismaPg>[0]),
  },
};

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
 * is attached once, and one never attached stops the start.
 */
export class OrmPrismaSetup<
  C extends OrmPrismaClientLike = OrmPrismaClientLike,
> extends OrmSetup<OrmPrisma> {
  private _given: OrmPrismaGiven | undefined;
  private _client: OrmPrismaClientClass<C> | undefined;
  private _native: OrmPrismaNative | undefined;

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
    const entry = (TYPES as Readonly<Record<string, OrmPrismaTypeEntry | undefined>>)[type];
    if (entry === undefined) {
      throw new DeveloperError(
        'leyyo.orm.prisma.unknown-type',
        'No Prisma database type of this name',
        {
          type,
          known: Object.keys(TYPES),
        },
      );
    }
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
        'The driver adapter of a Prisma instance comes from its SQL connection',
        { option: 'adapter' },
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
    attachGuard.check({ kind: 'prisma', name: this.name, owner: '@leyyo/orm-prisma' });
    const given = this.assertGiven(this._given, 'configure');
    const client = this.assertGiven(this._client, 'client');
    const native = this._native ?? {};
    return this.finish(() => new OrmPrisma(this.name, given, client, native)) as OrmPrisma<C>;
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
  private _isOwned = false;
  private _native: C | undefined;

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
  ) {
    this.name = name;
    this.type = given.type;
    this._given = given;
    this._clientClass = clientClass;
    this._options = options;
  }

  /**
   * The SQL connection of the instance: its own, or the attached one it shares.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap.
   */
  get database(): SqlBase {
    if (this._database === undefined) {
      throw new DeveloperError(
        'leyyo.orm.not-resolved',
        'The connection of an instance is known once the application starts',
        { kind: 'prisma', name: this.name },
      );
    }
    return this._database;
  }

  /** Whether the instance opened its connection itself, instead of sharing an attached one. */
  get isOwned(): boolean {
    return this._isOwned;
  }

  /**
   * The Prisma client, created on first use on the connection's pool.
   * @throws {DeveloperError} `leyyo.orm.not-resolved` before bootstrap, `leyyo.sql.not-open`
   * while the connection is closed.
   */
  get native(): C {
    if (this._native === undefined) {
      const adapter = this._given.entry.adapterOf(this.database);
      const client = new this._clientClass({ ...this._options, adapter });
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
    const extend = client.$extends as (extension: object) => C;
    return extend.call(client, {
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
          try {
            const result = await query(args);
            ormPrismaMetrics.executed(connection, label, operation, 'ok', seconds(startedAt));
            return result;
          } catch (e) {
            ormPrismaMetrics.executed(connection, label, operation, 'error', seconds(startedAt));
            throw e;
          }
        },
      },
    });
  }

  /**
   * Loads the SQL driver of the type and makes the connection: an attached connection of the
   * driver with the same parameters is shared, otherwise the instance opens one of its own.
   * `OrmPrismaHost` calls it at bootstrap, after the config is loaded.
   * @throws {DeveloperError} `leyyo.orm.prisma.missing-driver` when the driver is not installed,
   * `leyyo.orm.ambiguous-share` when several attached connections match, the errors of the
   * driver's config and of its connect.
   */
  async resolve(): Promise<void> {
    if (this._database !== undefined) {
      return;
    }
    const { type, entry, options } = this._given;
    let driver: OrmPrismaDriver;
    try {
      driver = await entry.load();
    } catch (e) {
      throw new DeveloperError(
        'leyyo.orm.prisma.missing-driver',
        `The Prisma type ${type} needs ${entry.packageName}; install it`,
        {
          name: this.name,
          type,
          packageName: entry.packageName,
          reason: e instanceof Error ? e.message : String(e),
        },
      );
    }
    const own = driver
      .create(this.name)
      .configure(options ?? entry.config)
      .$leyyo.build();
    const wanted = own.$leyyo.options();
    const matches = sqls
      .list()
      .filter(
        (d) =>
          d.constructor === own.constructor &&
          isDeepStrictEqual(d.$leyyo.options(), wanted) &&
          d.$leyyo.library === undefined,
      );
    if (matches.length > 1) {
      throw new DeveloperError(
        'leyyo.orm.ambiguous-share',
        'Several SQL connections have the parameters of this instance',
        { kind: 'prisma', name: this.name, connections: matches.map((d) => d.name) },
      );
    }
    const shared = matches[0];
    if (shared !== undefined) {
      this._database = shared;
      logger.named(this).info('A Prisma instance shares a SQL connection', {
        prisma: this.name,
        connection: shared.name,
      });
      return;
    }
    await own.connect();
    this._database = own;
    this._isOwned = true;
  }

  /**
   * Disconnects the client and closes the connection the instance owns; a shared one is closed by
   * its own lifecycle.
   */
  async close(): Promise<void> {
    const client = this._native;
    this._native = undefined;
    if (client !== undefined) {
      await client.$disconnect();
    }
    if (this._isOwned) {
      await this._database?.close();
    }
  }
}
