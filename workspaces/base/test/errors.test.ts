import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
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

describe('errors of the ORMs', () => {
  test('[orm-t16] the codes and classes the ORMs give map to the classes of their kind', () => {
    const cases: [Error, abstract new (...args: never[]) => object][] = [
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
      assert.ok(mapped instanceof cls, error.name);
      assert.notEqual((mapped as BaseError).cause ?? (mapped as Error).stack, undefined);
    }
  });

  test('[orm-t17] the error of the library inside an ORM error is mapped by the leyyo connection', () => {
    const pg = libraryError('error', { code: '23505' });
    const cases: [Error, unknown][] = [
      [libraryError('QueryFailedError', { driverError: pg }), pg],
      [drizzleError(pg), pg],
      [libraryError('SequelizeDatabaseError', { parent: pg }), pg],
    ];
    for (const [error, cause] of cases) {
      const db = database();
      assert.ok(ormErrorMapper.map(error, CLASSES, db) instanceof MappedError, error.name);
      testMatch.same(db.seen, [cause]);
    }
  });

  test('[orm-t18] errors of leyyo and errors of no database stay as they are', () => {
    const own = new MappedError('own');
    const plain = libraryError('TypeError');
    const validation = libraryError('SequelizeValidationError');
    const db = database();
    assert.equal(ormErrorMapper.map(own, CLASSES, db), own);
    assert.equal(ormErrorMapper.map(plain, CLASSES, db), plain);
    assert.equal(ormErrorMapper.map(validation, CLASSES, db), validation);
    assert.equal(ormErrorMapper.map('text', CLASSES, db), 'text');
    testMatch.same(db.seen, []);
    // A kind without a class goes to the connection, or stays.
    const timeout = libraryError('PrismaClientKnownRequestError', { code: 'P2024' });
    assert.equal(ormErrorMapper.map(timeout, {}), timeout);
  });

  test('[orm-t19] the classes of @leyyo/sql are the newest the installed version has', () => {
    class SqlConstraintError extends ConflictError {}
    class SqlDuplicateError extends ConflictError {}
    class SqlUnavailableError extends ServiceUnavailableError {}
    const old = ormErrorMapper.sqlClassesOf({ SqlConstraintError, SqlUnavailableError });
    assert.equal(old.duplicate, SqlConstraintError);
    assert.equal(old.integrity, SqlConstraintError);
    assert.equal(old.timeout, SqlUnavailableError);
    assert.equal(old.deadlock, undefined);
    const fresh = ormErrorMapper.sqlClassesOf({ SqlConstraintError, SqlDuplicateError });
    assert.equal(fresh.duplicate, SqlDuplicateError);
  });
});
