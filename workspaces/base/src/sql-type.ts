import { DeveloperError } from '@leyyo/core';

/** What an adapter needs of a SQL driver of leyyo: an instance built without opening it. */
export interface OrmSqlDriver<B> {
  create(name: string): {
    configure(value: object | string): { readonly $leyyo: { build(): B } };
  };
}

/** How an adapter reaches the SQL driver of a database type. */
export interface OrmSqlTypeEntry<B> {
  /** The driver's package, an optional peer of the adapter: `@leyyo/sql-postgres`. */
  readonly packageName: string;
  /** The FQN of the driver's config, read when `.configure(type)` has no options. */
  readonly config: string;
  /** Imports the driver. */
  readonly load: () => Promise<OrmSqlDriver<B>>;
}

/** Who asks, for the texts of the errors. */
export interface OrmSqlTypeAsker {
  /** The key of the error of an unknown type: `leyyo.orm.typeorm.unknown-type`. */
  readonly unknownTypeKey: string;
  /** The key of the error of a driver not installed: `leyyo.orm.typeorm.missing-driver`. */
  readonly missingDriverKey: string;
  /** The adapter's name in texts: `TypeORM`. */
  readonly label: string;
  /** The adapter's instance class, for the fix of `unknown-type`: `OrmTypeorm`. */
  readonly className: string;
  /** Why the type needs its driver, for the hint of `missing-driver`. */
  readonly hint: string;
}

/**
 * The database types of the SQL adapters (`.configure(type, options?)`): the entry of a type, and
 * the driver's instance built from the options or the config at bootstrap.
 * @internal
 */
export interface OrmSqlTypeTool {
  /**
   * The entry of a type.
   * `about` says what else a type maps to (`a TypeORM driver`), `usage` the rest of a setup's
   * chain for the fix (`.entities(...)`).
   * @throws {DeveloperError} `leyyo.orm.{kind}.unknown-type` for a type without one.
   */
  entryOf<E>(
    types: Readonly<Record<string, E>>,
    type: string,
    asker: OrmSqlTypeAsker & { readonly about: string; readonly usage: string },
  ): E;
  /**
   * Imports the type's driver and builds an instance of it named `name`, from `options` or, when
   * they are missing, from the driver's config; it is not opened.
   * @throws {DeveloperError} `leyyo.orm.{kind}.missing-driver` when the driver is not installed,
   * and the errors of the driver's config.
   */
  build<B>(
    entry: OrmSqlTypeEntry<B>,
    given: { readonly name: string; readonly type: string; readonly options: object | undefined },
    asker: OrmSqlTypeAsker,
  ): Promise<B>;
  /**
   * The settings of a SQL server (they have a `host`) with the default time limits of the SQL
   * drivers (`SQL_TIMEOUT_DEFAULTS` of `@leyyo/sql`: connect and acquire 10 s, statement 5 min)
   * where they are missing, so a pool the ORM opens itself waits no longer than the driver's
   * own would (`dsr.10.3`); a value given, `0` included, stays. Other settings (a file of
   * SQLite) come back as they are.
   */
  timeoutsOf<S extends object>(settings: S): Promise<S>;
}

class OrmSqlTypeToolImpl implements OrmSqlTypeTool {
  entryOf<E>(
    types: Readonly<Record<string, E>>,
    type: string,
    asker: OrmSqlTypeAsker & { readonly about: string; readonly usage: string },
  ): E {
    const entry = Object.hasOwn(types, type) ? types[type] : undefined;
    if (entry === undefined) {
      const known = Object.keys(types);
      throw new DeveloperError(
        asker.unknownTypeKey,
        `No ${asker.label} database type "${type}"; known: ${known.join(', ')}`,
        {
          type,
          known,
          hint: `Each type maps to a SQL driver of leyyo and ${asker.about}; only the listed types have one.`,
          fix: `Use one of the known types: ${asker.className}.create().configure('${known[0] ?? 'postgres'}')${asker.usage}.`,
        },
      );
    }
    return entry;
  }

  async build<B>(
    entry: OrmSqlTypeEntry<B>,
    given: { readonly name: string; readonly type: string; readonly options: object | undefined },
    asker: OrmSqlTypeAsker,
  ): Promise<B> {
    let driver: OrmSqlDriver<B>;
    try {
      driver = await entry.load();
    } catch (e) {
      throw new DeveloperError(
        asker.missingDriverKey,
        `The ${asker.label} type ${given.type} needs ${entry.packageName}; install it`,
        {
          name: given.name,
          type: given.type,
          packageName: entry.packageName,
          reason: e instanceof Error ? e.message : String(e),
          hint: asker.hint,
          fix: `npm install ${entry.packageName}, or configure the instance with a type whose driver is installed.`,
        },
      );
    }
    // Built outside the pool and never attached: the adapter owns it, to read its settings and
    // to map its errors (`dsr.8`). @leyyo/sql is a peer of every SQL adapter.
    const { sqlLayerConnections } = await import('@leyyo/sql');
    return sqlLayerConnections.build(driver, given.name, given.options ?? entry.config);
  }

  async timeoutsOf<S extends object>(settings: S): Promise<S> {
    if (!('host' in settings)) {
      return settings;
    }
    const { SQL_TIMEOUT_DEFAULTS } = await import('@leyyo/sql');
    const given = settings as {
      readonly connectTimeoutMs?: number | undefined;
      readonly statementTimeoutMs?: number | undefined;
      readonly pool?: { readonly acquireTimeoutMs?: number | undefined } | undefined;
    };
    return {
      ...settings,
      connectTimeoutMs: given.connectTimeoutMs ?? SQL_TIMEOUT_DEFAULTS.connectMs,
      statementTimeoutMs: given.statementTimeoutMs ?? SQL_TIMEOUT_DEFAULTS.statementMs,
      pool: {
        ...given.pool,
        acquireTimeoutMs: given.pool?.acquireTimeoutMs ?? SQL_TIMEOUT_DEFAULTS.acquireMs,
      },
    };
  }
}

/**
 * The database types of the SQL adapters; only the adapters of leyyo/orm-mono call it.
 * @internal
 */
export const ormSqlType: OrmSqlTypeTool = new OrmSqlTypeToolImpl();
