import { BaseError, type ErrorParams } from '@leyyo/core';
import type { OrmErrorKind } from './orm-error-kind.ts';

/** An error class an ORM error is wrapped in, with the cause kept: `SqlDuplicateError`. */
export interface OrmErrorClass {
  from(e: unknown, params?: ErrorParams): BaseError;
}

/** The error class of each kind; a kind without one is left to the driver's mapping. */
export type OrmErrorClasses = Readonly<Partial<Record<OrmErrorKind, OrmErrorClass>>>;

/** A leyyo SQL connection, which maps the errors of its library: `SqlBase.mapError`. */
export interface OrmErrorDatabase {
  mapError(e: unknown, op?: string): BaseError;
}

/**
 * Maps the errors of the ORMs to the error classes of leyyo, so a taken unique key is a 409
 * (`SqlDuplicateError`), not the library's error answered as a 500.
 */
export interface OrmErrorMapper {
  /**
   * The error of leyyo for an error of an ORM: an error of leyyo stays as it is; a kind the ORM
   * names itself (Prisma's `P2002`, Sequelize's `SequelizeUniqueConstraintError`, MikroORM's
   * `UniqueConstraintViolationException`, MongoDB's `11000`, better-sqlite3's
   * `SQLITE_CONSTRAINT_UNIQUE`) is wrapped in the class of `classes`;
   * otherwise the error of the database library inside the ORM's error (TypeORM's `driverError`,
   * Sequelize's `parent`, Drizzle's `cause`) is mapped by the leyyo connection of the same
   * library, `database`. Any other error, not one of a database, is returned as it is.
   *
   * `params` are what the messages of the classes need: `{ database, op }` for the classes of
   * `@leyyo/sql`, `{ store, op }` for the ones of `@leyyo/document`. The wrapped error gets them
   * with what the error itself tells: the failed constraint, and for a taken key of MongoDB its
   * collection, its index and the fields of the key as `key` (never their values, which may be
   * personal data). A taken key also gets its `table` (the library's `table` field) and its
   * `fields` (Prisma's `meta.target`, Sequelize's `fields`, MongoDB's `keyPattern`), never their
   * values. `database` gets the `op` of `params`.
   */
  map(
    e: unknown,
    classes: OrmErrorClasses,
    database?: OrmErrorDatabase,
    params?: ErrorParams,
  ): unknown;
  /** The kind an ORM gives an error itself (by its code or class name), if any. */
  kindOf(e: unknown): OrmErrorKind | undefined;
  /**
   * The error of the database library an error of an ORM wraps: the error itself for a MikroORM
   * exception (it copies the library error's fields), `undefined` for an error of no database.
   */
  causeOf(e: unknown): unknown;
  /**
   * The classes of `@leyyo/sql`, from its exports (`import * as sql from '@leyyo/sql'`): the
   * newest one of each kind the installed version has (`SqlDuplicateError`, else the older
   * `SqlConstraintError`).
   */
  sqlClassesOf(sql: object): OrmErrorClasses;
}

// Prisma's codes: https://www.prisma.io/docs/orm/reference/error-reference
const PRISMA_KINDS: Readonly<Record<string, OrmErrorKind>> = {
  P2002: 'duplicate',
  P2003: 'integrity',
  P2011: 'integrity',
  P2014: 'integrity',
  P2034: 'deadlock',
  P1001: 'unavailable',
  P1002: 'unavailable',
  P1017: 'unavailable',
  P1008: 'timeout',
  P2024: 'timeout',
};

// The error classes of Sequelize and MikroORM, and the network errors of the MongoDB driver.
const NAMED_KINDS: Readonly<Record<string, OrmErrorKind>> = {
  SequelizeUniqueConstraintError: 'duplicate',
  SequelizeForeignKeyConstraintError: 'integrity',
  SequelizeTimeoutError: 'timeout',
  SequelizeConnectionError: 'unavailable',
  SequelizeConnectionRefusedError: 'unavailable',
  SequelizeConnectionAcquireTimeoutError: 'timeout',
  SequelizeConnectionTimedOutError: 'timeout',
  SequelizeHostNotFoundError: 'unavailable',
  SequelizeHostNotReachableError: 'unavailable',
  UniqueConstraintViolationException: 'duplicate',
  ForeignKeyConstraintViolationException: 'integrity',
  NotNullConstraintViolationException: 'integrity',
  CheckConstraintViolationException: 'integrity',
  DeadlockException: 'deadlock',
  LockWaitTimeoutException: 'deadlock',
  ConnectionException: 'unavailable',
  MongoNetworkError: 'unavailable',
  MongoNetworkTimeoutError: 'timeout',
  MongoServerSelectionError: 'unavailable',
};

// The codes of better-sqlite3 (TypeORM's and Prisma's SQLite), which no leyyo driver maps.
const SQLITE_KINDS: Readonly<Record<string, OrmErrorKind>> = {
  SQLITE_CONSTRAINT_UNIQUE: 'duplicate',
  SQLITE_CONSTRAINT_PRIMARYKEY: 'duplicate',
  SQLITE_CONSTRAINT_FOREIGNKEY: 'integrity',
  SQLITE_CONSTRAINT_NOTNULL: 'integrity',
  SQLITE_CONSTRAINT_CHECK: 'integrity',
  SQLITE_BUSY: 'deadlock',
  SQLITE_LOCKED: 'deadlock',
};

// MongoDB's duplicate key codes.
const MONGO_DUPLICATES: ReadonlySet<number> = new Set([11000, 11001]);

// The error class names of each kind in `@leyyo/sql`, the newest first.
const SQL_CLASSES: Readonly<Record<OrmErrorKind, readonly string[]>> = {
  duplicate: ['SqlDuplicateError', 'SqlConstraintError'],
  integrity: ['SqlIntegrityError', 'SqlConstraintError'],
  deadlock: ['SqlDeadlockError'],
  unavailable: ['SqlUnavailableError'],
  timeout: ['SqlTimeoutError', 'SqlUnavailableError'],
};

class OrmErrorMapperImpl implements OrmErrorMapper {
  map(
    e: unknown,
    classes: OrmErrorClasses,
    database?: OrmErrorDatabase,
    params: ErrorParams = {},
  ): unknown {
    if (e instanceof BaseError) {
      return e;
    }
    const kind = this.kindOf(e);
    const cls = kind === undefined ? undefined : classes[kind];
    if (cls !== undefined) {
      return cls.from(e, { ...params, ...this._paramsOf(e, kind === 'duplicate') });
    }
    const cause = this.causeOf(e);
    if (cause !== undefined && database !== undefined) {
      const { op } = params;
      return database.mapError(cause, typeof op === 'string' ? op : undefined);
    }
    return e;
  }

  kindOf(e: unknown): OrmErrorKind | undefined {
    if (!this._isObject(e)) {
      return undefined;
    }
    const { code, name } = e;
    if (typeof code === 'string' && Object.hasOwn(PRISMA_KINDS, code) && this._isPrisma(e)) {
      return PRISMA_KINDS[code];
    }
    if (typeof code === 'number' && MONGO_DUPLICATES.has(code) && this._isMongo(e)) {
      return 'duplicate';
    }
    if (typeof name === 'string' && Object.hasOwn(NAMED_KINDS, name)) {
      return NAMED_KINDS[name];
    }
    const cause = this.causeOf(e);
    // `query_timeout` of pg: an error with nothing but this message.
    if (this._isObject(cause) && cause['message'] === 'Query read timeout') {
      return 'timeout';
    }
    const causeCode = this._isObject(cause) ? cause['code'] : undefined;
    return typeof causeCode === 'string' && Object.hasOwn(SQLITE_KINDS, causeCode)
      ? SQLITE_KINDS[causeCode]
      : undefined;
  }

  causeOf(e: unknown): unknown {
    if (!this._isObject(e)) {
      return undefined;
    }
    // Drizzle's error keeps the name `Error`; its class tells it.
    const name = typeof e['name'] === 'string' ? e['name'] : '';
    const className = typeof e.constructor === 'function' ? e.constructor.name : '';
    if (name === 'QueryFailedError') {
      return e['driverError'] ?? e;
    }
    if (className === 'DrizzleQueryError') {
      return e['cause'] ?? e;
    }
    if (name.startsWith('Sequelize')) {
      return e['parent'] ?? e['original'];
    }
    if (name.startsWith('PrismaClient')) {
      return e;
    }
    // An error of a database library itself (or a MikroORM exception, which copies its fields):
    // node:sqlite's `errcode`, the SQL state, the number or the code of the server.
    return ['errcode', 'sqlState', 'errno', 'code', 'number'].some((k) => k in e) ? e : undefined;
  }

  sqlClassesOf(sql: object): OrmErrorClasses {
    const exports = sql as Record<string, unknown>;
    const classes: Partial<Record<OrmErrorKind, OrmErrorClass>> = {};
    for (const [kind, names] of Object.entries(SQL_CLASSES) as [OrmErrorKind, string[]][]) {
      const found = names.map((n) => exports[n]).find((c) => typeof c === 'function') as
        OrmErrorClass | undefined;
      if (found !== undefined) {
        classes[kind] = found;
      }
    }
    return classes;
  }

  /**
   * What an error tells about itself for the message of its class: the failed constraint (pg,
   * mysql2), and for a taken key of MongoDB (`E11000 duplicate key error collection: db.users
   * index: email_1 dup key: ...`) the collection, the index and the fields of the key (the index
   * when the error has no `keyValue`).
   */
  private _paramsOf(e: unknown, isDuplicate: boolean): ErrorParams {
    const params: ErrorParams = {};
    const cause = this.causeOf(e);
    const constraint = this._isObject(cause) ? cause['constraint'] : undefined;
    if (typeof constraint === 'string') {
      params['constraint'] = constraint;
    }
    if (isDuplicate) {
      const reported = this._driverKeyOf(cause);
      const table = this._isObject(cause) ? cause['table'] : undefined;
      if (typeof table === 'string' && table !== '') {
        params['table'] = table;
      } else if (reported.table !== undefined) {
        params['table'] = reported.table;
      }
      const ormFields = this._fieldsOf(e);
      const fields = ormFields.length > 0 ? ormFields : reported.fields;
      if (fields.length > 0) {
        params['fields'] = fields;
      }
    }
    if (!this._isObject(e) || !this._isMongo(e) || !MONGO_DUPLICATES.has(e['code'] as number)) {
      return params;
    }
    const message = typeof e['message'] === 'string' ? e['message'] : '';
    const collection = /collection: [^.\s]+\.(\S+)/.exec(message)?.[1];
    if (collection !== undefined) {
      params['collection'] = collection;
    }
    const index = /index: (\S+)/.exec(message)?.[1];
    if (index !== undefined) {
      params['index'] = index;
    }
    // A bulk write tells the key without its fields; the index names them then.
    const keyValue = e['keyValue'];
    const fields = this._isObject(keyValue) ? Object.keys(keyValue) : [];
    const key = fields.length > 0 ? fields.join(', ') : index;
    if (key !== undefined) {
      params['key'] = key;
    }
    return params;
  }

  /**
   * The fields of a taken key as the ORM tells them, never their values: Prisma's `meta.target`
   * (or the constraint of its driver adapter's error), Sequelize's `fields` (a list, or the keys of an object), MongoDB's
   * `keyPattern` (else the keys of `keyValue`).
   */
  private _fieldsOf(e: unknown): string[] {
    if (!this._isObject(e)) {
      return [];
    }
    const names = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((i): i is string => typeof i === 'string') : [];
    const keys = (value: unknown): string[] => (this._isObject(value) ? Object.keys(value) : []);
    if (this._isPrisma(e)) {
      const meta = e['meta'];
      const adapter = this._isObject(meta) ? meta['driverAdapterError'] : undefined;
      const cause = this._isObject(adapter) ? adapter['cause'] : undefined;
      const constraint = this._isObject(cause) ? cause['constraint'] : undefined;
      const fields = names(this._isObject(meta) ? meta['target'] : undefined);
      return fields.length > 0
        ? fields
        : names(this._isObject(constraint) ? constraint['fields'] : undefined);
    }
    if (typeof e['name'] === 'string' && e['name'].startsWith('Sequelize')) {
      // An object of the fields and their values, or (SQLite) a list of the fields.
      const fields = e['fields'];
      return Array.isArray(fields) ? names(fields) : keys(fields);
    }
    if (this._isMongo(e)) {
      const pattern = keys(e['keyPattern']);
      return pattern.length > 0 ? pattern : keys(e['keyValue']);
    }
    return [];
  }

  /**
   * The table and the fields of a taken key as the database driver under the ORM tells them, never
   * their values: SQLite's message (`UNIQUE constraint failed: shops.name, shops.city`) and
   * PostgreSQL's `detail` (`Key (name, city)=(...) already exists.`). The others name only the
   * constraint.
   */
  private _driverKeyOf(cause: unknown): { table?: string; fields: string[] } {
    if (!this._isObject(cause)) {
      return { fields: [] };
    }
    const message = typeof cause['message'] === 'string' ? cause['message'] : '';
    const sqlite = /UNIQUE constraint failed: ([^\n]+)/.exec(message)?.[1];
    if (sqlite !== undefined) {
      const columns = sqlite.split(',').map((c) => c.trim().split('.'));
      const table = columns[0]?.length === 2 ? columns[0][0] : undefined;
      const fields = columns.map((c) => c[c.length - 1] ?? '').filter((f) => f !== '');
      return table === undefined ? { fields } : { table, fields };
    }
    const detail = typeof cause['detail'] === 'string' ? cause['detail'] : '';
    const key = /^Key \((.+?)\)=\(/.exec(detail)?.[1];
    if (key !== undefined) {
      return {
        fields: key
          .split(',')
          .map((f) => f.trim().replace(/^"|"$/g, ''))
          .filter((f) => f !== ''),
      };
    }
    return { fields: [] };
  }

  private _isObject(e: unknown): e is Record<string, unknown> {
    return typeof e === 'object' && e !== null;
  }

  private _isPrisma(e: Record<string, unknown>): boolean {
    return typeof e['name'] === 'string' && e['name'].startsWith('PrismaClient');
  }

  private _isMongo(e: Record<string, unknown>): boolean {
    return typeof e['name'] === 'string' && e['name'].startsWith('Mongo');
  }
}

/** Maps the errors of the ORMs to the error classes of leyyo. */
export const ormErrorMapper: OrmErrorMapper = new OrmErrorMapperImpl();
