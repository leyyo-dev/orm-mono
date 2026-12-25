import {
  transportPolicy,
  type DeveloperError,
  type TransportInsecure,
  type TransportTls,
} from '@leyyo/core';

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

/**
 * The developer errors of an adapter about its database types. The tool gives the values; each
 * adapter writes its own key, message, `hint` and `fix` as literals (`err.2.4`, `err.2.11`), so
 * the error pages of leyyo/site find every key.
 */
export interface OrmSqlTypeAsker {
  /** `leyyo.orm.{kind}.unknown-type`: no database type of the name; `known` are the types. */
  readonly unknownType: (type: string, known: readonly string[]) => DeveloperError;
  /**
   * `leyyo.orm.{kind}.missing-driver`: the SQL driver package of the type could not be loaded;
   * `reason` is the loader's message.
   */
  readonly missingDriver: (
    name: string,
    type: string,
    packageName: string,
    reason: string,
  ) => DeveloperError;
}

/**
 * The database types of the SQL adapters (`.configure(type, options?)`): the entry of a type, and
 * the driver's instance built from the options or the config at bootstrap.
 * @internal
 */
export interface OrmSqlTypeTool {
  /**
   * The entry of a type.
   * @throws {DeveloperError} the asker's `unknown-type` error for a type without one.
   */
  entryOf<E>(types: Readonly<Record<string, E>>, type: string, asker: OrmSqlTypeAsker): E;
  /**
   * Imports the type's driver and builds an instance of it named `name`, from `options` or, when
   * they are missing, from the driver's config; it is not opened.
   * @throws {DeveloperError} the asker's `missing-driver` error when the driver is not installed,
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
  /**
   * The `query_timeout` of `pg` for a pool the ORM opens itself: 10 s above the statement timeout
   * of the settings, so the server ends a slow statement and this ends a wait for a server that
   * fell silent, which its own timeout cannot. Nothing without a statement timeout (`0`).
   */
  queryTimeoutOf(settings: { readonly statementTimeoutMs?: number | undefined }): {
    readonly query_timeout?: number;
  };
  /**
   * Whether the pool the ORM opens itself to a SQL server goes with TLS, as the SQL drivers of
   * leyyo decide it (todo common-1660): `ssl: true` on, `ssl: false` off, and when `ssl` is
   * missing on off loopback and off on loopback (a developer machine and its containers). Settings
   * without a `host` (a file of SQLite) are never on.
   */
  isTlsOn(settings: object): boolean;
  /**
   * How a pool with TLS `isOn` is protected, when the library's own TLS options are `own` (the
   * `ssl` of `.native(...)`): `none` off, `unverified` when `own` turns the check of the
   * certificate off (`rejectUnauthorized: false`), `verified` otherwise.
   */
  tlsOf(isOn: boolean, own?: unknown): TransportTls;
  /**
   * The `ssl` option of a library whose TLS is one option (pg, mysql2), as the SQL drivers of
   * leyyo set it, with `own` the `ssl` of `.native(...)`: `off` for `ssl: false`; `own`, else
   * `on`, when TLS is on (`isTlsOn`); `own` as it is, or nothing, on loopback without `ssl`. With
   * how it is protected (`tlsOf`).
   */
  sslOf(
    settings: object,
    own: unknown,
    values: { readonly on: unknown; readonly off: unknown },
  ): { readonly options: { readonly ssl?: unknown }; readonly tls: TransportTls };
  /**
   * The TLS options of SQL Server (tedious, the `mssql` library): `encrypt` when TLS is on
   * (`isTlsOn`), and the certificate verified unless `own` (the library's own options of
   * `.native(...)`) has `trustServerCertificate: true`, which is `unverified`. Off, the
   * certificate is trusted as before, on loopback only (the policy refuses `none` elsewhere).
   */
  mssqlOf(
    settings: object,
    own?: { readonly trustServerCertificate?: unknown },
  ): {
    readonly options: { readonly encrypt: boolean; readonly trustServerCertificate: boolean };
    readonly tls: TransportTls;
  };
  /**
   * Reports the pool the ORM opens itself to the transport policy of `@leyyo/core`: off loopback
   * it goes with TLS and the certificate verified unless the settings have an exception
   * (`insecure: { reason }` of the SQL driver's options, or its `<PREFIX>_INSECURE_REASON`). The
   * kind is the database type (`mssql`), so the policy lists it once with the SQL driver's own
   * report. Settings without a `host` are not reported.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  checkTransport(given: {
    readonly type: string;
    readonly name: string;
    readonly settings: object;
    readonly tls: TransportTls;
    readonly setting: string;
  }): void;
}

/** The part of a SQL server's settings the transport policy reads. */
interface OrmSqlServerTransport {
  readonly host: string;
  readonly port?: number | undefined;
  readonly password?: string | undefined;
  readonly ssl?: boolean | undefined;
  readonly insecure?: TransportInsecure | undefined;
}

/** How much longer a query may wait on the client than its statement may run on the server. */
const QUERY_MARGIN_MS = 10_000;
/** The longest time a Node.js timer takes. */
const LONGEST_TIMER_MS = 2_147_483_647;

class OrmSqlTypeToolImpl implements OrmSqlTypeTool {
  entryOf<E>(types: Readonly<Record<string, E>>, type: string, asker: OrmSqlTypeAsker): E {
    const entry = Object.hasOwn(types, type) ? types[type] : undefined;
    if (entry === undefined) {
      throw asker.unknownType(type, Object.keys(types));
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
      throw asker.missingDriver(
        given.name,
        given.type,
        entry.packageName,
        e instanceof Error ? e.message : String(e),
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

  queryTimeoutOf(settings: { readonly statementTimeoutMs?: number | undefined }): {
    readonly query_timeout?: number;
  } {
    const { statementTimeoutMs = 0 } = settings;
    return statementTimeoutMs > 0
      ? { query_timeout: Math.min(statementTimeoutMs + QUERY_MARGIN_MS, LONGEST_TIMER_MS) }
      : {};
  }

  isTlsOn(settings: object): boolean {
    if (!this._isServer(settings)) {
      return false;
    }
    return settings.ssl ?? !transportPolicy.isLoopback(settings.host);
  }

  tlsOf(isOn: boolean, own?: unknown): TransportTls {
    if (!isOn) {
      return 'none';
    }
    return typeof own === 'object' &&
      own !== null &&
      (own as { readonly rejectUnauthorized?: unknown }).rejectUnauthorized === false
      ? 'unverified'
      : 'verified';
  }

  sslOf(
    settings: object,
    own: unknown,
    values: { readonly on: unknown; readonly off: unknown },
  ): { readonly options: { readonly ssl?: unknown }; readonly tls: TransportTls } {
    if (this._isServer(settings) && settings.ssl === false) {
      return { options: { ssl: values.off }, tls: 'none' };
    }
    if (this.isTlsOn(settings)) {
      return { options: { ssl: own ?? values.on }, tls: this.tlsOf(true, own) };
    }
    return own === undefined
      ? { options: {}, tls: 'none' }
      : { options: { ssl: own }, tls: this.tlsOf(own !== false, own) };
  }

  mssqlOf(
    settings: object,
    own?: { readonly trustServerCertificate?: unknown },
  ): {
    readonly options: { readonly encrypt: boolean; readonly trustServerCertificate: boolean };
    readonly tls: TransportTls;
  } {
    if (!this.isTlsOn(settings)) {
      return { options: { encrypt: false, trustServerCertificate: true }, tls: 'none' };
    }
    const isTrusted = own?.trustServerCertificate === true;
    return {
      options: { encrypt: true, trustServerCertificate: isTrusted },
      tls: isTrusted ? 'unverified' : 'verified',
    };
  }

  checkTransport(given: {
    readonly type: string;
    readonly name: string;
    readonly settings: object;
    readonly tls: TransportTls;
    readonly setting: string;
  }): void {
    const { settings } = given;
    if (!this._isServer(settings)) {
      return;
    }
    transportPolicy.check({
      kind: given.type,
      name: given.name,
      address:
        settings.port === undefined ? settings.host : `${settings.host}:${String(settings.port)}`,
      tls: given.tls,
      hasCredentials: settings.password !== undefined,
      insecure: settings.insecure,
      setting: given.setting,
    });
  }

  /** Whether settings are a SQL server's (they have a `host`). */
  private _isServer(settings: object): settings is OrmSqlServerTransport {
    return 'host' in settings && typeof settings.host === 'string';
  }
}

/**
 * The database types of the SQL adapters; only the adapters of leyyo/orm-mono call it.
 * @internal
 */
export const ormSqlType: OrmSqlTypeTool = new OrmSqlTypeToolImpl();
