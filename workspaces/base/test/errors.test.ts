import { describe, expect, it } from 'vitest';
import { BaseError, ConflictError, ServiceUnavailableError } from '@leyyo/core';
import { ormErrorMapper, type OrmErrorClasses, type OrmErrorDatabase } from '@leyyo/orm';

class DuplicateError extends ConflictError {}
class IntegrityError extends ConflictError {}
class DeadlockError extends ConflictError {}
class UnavailableError extends ServiceUnavailableError {}
class MappedError extends BaseError {}

const CLASSES: OrmErrorClasses = {
  duplicate: DuplicateError,
  integrity: IntegrityError,
  deadlock: DeadlockError,
  unavailable: UnavailableError,
};

/** A database that maps every error it gets, remembering it. */
const database = (): OrmErrorDatabase & { readonly seen: unknown[] } => {
  const seen: unknown[] = [];
  return {
    seen,
    mapError: (e) => {
      seen.push(e);
      return MappedError.from(e);
    },
  };
};

/** An error of a library: a native error with the fields the library sets. */
const libraryError = (name: string, fields: object = {}): Error =>
  Object.assign(new Error('failed'), { name }, fields);

/** An error as Drizzle throws it: its class is DrizzleQueryError, its name stays `Error`. */
const drizzleError = (cause: unknown): Error => {
  class DrizzleQueryError {
    readonly isDrizzle = true;
  }
  return Object.setPrototypeOf(
    libraryError('Error', { cause }),
    DrizzleQueryError.prototype,
  ) as Error;
};

describe('[8.1] errors of the ORMs', () => {
  it('[8.1.1] the codes and classes the ORMs give map to the classes of their kind', () => {
    const cases: [Error, unknown][] = [
      [libraryError('PrismaClientKnownRequestError', { code: 'P2002' }), DuplicateError],
      [libraryError('PrismaClientKnownRequestError', { code: 'P2003' }), IntegrityError],
      [libraryError('PrismaClientKnownRequestError', { code: 'P2034' }), DeadlockError],
      [libraryError('PrismaClientInitializationError', { code: 'P1001' }), UnavailableError],
      [libraryError('SequelizeUniqueConstraintError'), DuplicateError],
      [libraryError('SequelizeForeignKeyConstraintError'), IntegrityError],
      [libraryError('SequelizeConnectionRefusedError'), UnavailableError],
      [libraryError('UniqueConstraintViolationException', { code: '23505' }), DuplicateError],
      [libraryError('NotNullConstraintViolationException'), IntegrityError],
      [libraryError('DeadlockException'), DeadlockError],
      [libraryError('MongoServerError', { code: 11000 }), DuplicateError],
      [libraryError('MongoBulkWriteError', { code: 11000 }), DuplicateError],
      [libraryError('MongoServerSelectionError'), UnavailableError],
      [
        libraryError('QueryFailedError', {
          driverError: libraryError('SqliteError', { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
        }),
        DuplicateError,
      ],
    ];
    for (const [error, cls] of cases) {
      const mapped = ormErrorMapper.map(error, CLASSES);
      expect(mapped, error.name).toBeInstanceOf(cls);
      expect((mapped as BaseError).cause ?? (mapped as Error).stack).toBeDefined();
    }
  });

  it('[8.1.2] the error of the library inside an ORM error is mapped by the leyyo connection', () => {
    const pg = libraryError('error', { code: '23505' });
    const cases: [Error, unknown][] = [
      [libraryError('QueryFailedError', { driverError: pg }), pg],
      [drizzleError(pg), pg],
      [libraryError('SequelizeDatabaseError', { parent: pg }), pg],
    ];
    for (const [error, cause] of cases) {
      const db = database();
      expect(ormErrorMapper.map(error, CLASSES, db), error.name).toBeInstanceOf(MappedError);
      expect(db.seen).toEqual([cause]);
    }
  });

  it('[8.1.3] errors of leyyo and errors of no database stay as they are', () => {
    const own = new MappedError('own');
    const plain = libraryError('TypeError');
    const validation = libraryError('SequelizeValidationError');
    const db = database();
    expect(ormErrorMapper.map(own, CLASSES, db)).toBe(own);
    expect(ormErrorMapper.map(plain, CLASSES, db)).toBe(plain);
    expect(ormErrorMapper.map(validation, CLASSES, db)).toBe(validation);
    expect(ormErrorMapper.map('text', CLASSES, db)).toBe('text');
    expect(db.seen).toEqual([]);
    // A kind without a class goes to the connection, or stays.
    const timeout = libraryError('PrismaClientKnownRequestError', { code: 'P2024' });
    expect(ormErrorMapper.map(timeout, {})).toBe(timeout);
  });

  it('[8.1.4] the classes of @leyyo/sql are the newest the installed version has', () => {
    class SqlConstraintError extends ConflictError {}
    class SqlDuplicateError extends ConflictError {}
    class SqlUnavailableError extends ServiceUnavailableError {}
    const old = ormErrorMapper.sqlClassesOf({ SqlConstraintError, SqlUnavailableError });
    expect(old.duplicate).toBe(SqlConstraintError);
    expect(old.integrity).toBe(SqlConstraintError);
    expect(old.timeout).toBe(SqlUnavailableError);
    expect(old.deadlock).toBeUndefined();
    const fresh = ormErrorMapper.sqlClassesOf({ SqlConstraintError, SqlDuplicateError });
    expect(fresh.duplicate).toBe(SqlDuplicateError);
  });
});
