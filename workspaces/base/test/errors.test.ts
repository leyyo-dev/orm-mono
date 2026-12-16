import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { BaseError, ConflictError, ServiceUnavailableError } from '@leyyo/core';
import { ormErrorMapper, type OrmErrorClasses, type OrmErrorDatabase } from '@leyyo/orm';
import * as leyyoSql from '@leyyo/sql';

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

  test('[orm-t190] a kind the ORM names itself gets the params its message needs, no placeholder left', () => {
    const classes = ormErrorMapper.sqlClassesOf(leyyoSql);
    const params = { connection: 'notes', driver: 'drizzle', op: 'execute' };
    const errors = [
      libraryError('PrismaClientKnownRequestError', { code: 'P2002' }),
      libraryError('SequelizeUniqueConstraintError', { parent: { constraint: 'uq_note' } }),
      libraryError('UniqueConstraintViolationException', { code: '23505' }),
      libraryError('DeadlockException'),
      libraryError('PrismaClientInitializationError', { code: 'P1001' }),
      libraryError('QueryFailedError', {
        driverError: libraryError('SqliteError', { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
      }),
    ];
    for (const error of errors) {
      const mapped = ormErrorMapper.map(error, classes, undefined, params) as BaseError;
      assert.ok(mapped instanceof BaseError, error.name);
      assert.ok(!mapped.message.includes('{{'), mapped.message);
      assert.ok(mapped.message.includes('notes'), mapped.message);
    }
    const unique = ormErrorMapper.map(errors[1], classes, undefined, params) as BaseError;
    testMatch.like(unique.params, {
      connection: 'notes',
      driver: 'drizzle',
      op: 'execute',
      constraint: 'uq_note',
    });
    // The connection that maps the library's error gets the call's op.
    const ops: (string | undefined)[] = [];
    const db: OrmErrorDatabase = {
      mapError: (e, op) => {
        ops.push(op);
        return MappedError.from(e);
      },
    };
    const pg = libraryError('error', { code: '23505' });
    ormErrorMapper.map(libraryError('QueryFailedError', { driverError: pg }), classes, db, params);
    testMatch.same(ops, ['execute']);
  });

  test('[orm-t191] a taken key of MongoDB tells its collection, its index and the fields of the key', () => {
    class ExistsError extends ConflictError {}
    const message =
      'E11000 duplicate key error collection: shop.users index: email_1 dup key: { email: "a@b.c" }';
    const single = libraryError('MongoServerError', {
      code: 11000,
      message,
      keyValue: { email: 'a@b.c' },
    });
    const mapped = ormErrorMapper.map(single, { duplicate: ExistsError }, undefined, {
      store: 'shop',
      op: 'save',
    }) as BaseError;
    testMatch.like(mapped.params, {
      store: 'shop',
      op: 'save',
      collection: 'users',
      index: 'email_1',
      key: 'email',
    });
    // The value of the key may be personal data; it never reaches the params.
    assert.ok(!JSON.stringify(mapped.params).includes('a@b.c'));
    const bulk = libraryError('MongoBulkWriteError', { code: 11000, message });
    const fromBulk = ormErrorMapper.map(bulk, { duplicate: ExistsError }) as BaseError;
    testMatch.like(fromBulk.params, { collection: 'users', key: 'email_1' });
  });

  test('[orm-t195] a duplicate the ORM does not describe takes its table and fields from the driver under it', () => {
    const params = { connection: 'shop', driver: 'typeorm', op: 'save' };
    const map = (error: Error): BaseError =>
      ormErrorMapper.map(error, CLASSES, undefined, params) as BaseError;
    const sqlite = map(
      libraryError('QueryFailedError', {
        driverError: Object.assign(new Error('UNIQUE constraint failed: shops.name, shops.city'), {
          code: 'SQLITE_CONSTRAINT_UNIQUE',
        }),
      }),
    );
    testMatch.like(sqlite.params, { table: 'shops', fields: ['name', 'city'] });
    // MikroORM's exception copies the fields of pg's error (`table`, `detail`).
    const postgres = map(
      libraryError('UniqueConstraintViolationException', {
        code: '23505',
        table: 'shops',
        detail: 'Key (name, "City")=(Velo, Izmir) already exists.',
      }),
    );
    testMatch.like(postgres.params, { table: 'shops', fields: ['name', 'City'] });
    assert.ok(!JSON.stringify(postgres.params).includes('Velo'));
  });

  test('[orm-t194] a taken key names its table and fields as the ORM tells them, never the values', () => {
    const params = { connection: 'shop', driver: 'typeorm', op: 'save' };
    const map = (error: Error): BaseError =>
      ormErrorMapper.map(error, CLASSES, undefined, params) as BaseError;
    const prisma = map(
      libraryError('PrismaClientKnownRequestError', {
        code: 'P2002',
        meta: { modelName: 'User', target: ['email'] },
      }),
    );
    testMatch.like(prisma.params, { fields: ['email'] });
    const adapter = map(
      libraryError('PrismaClientKnownRequestError', {
        code: 'P2002',
        meta: {
          modelName: 'User',
          driverAdapterError: {
            cause: { kind: 'UniqueConstraintViolation', constraint: { fields: ['org', 'email'] } },
          },
        },
      }),
    );
    testMatch.like(adapter.params, { fields: ['org', 'email'] });
    const sequelize = map(
      libraryError('SequelizeUniqueConstraintError', {
        fields: { email: 'ann@example.com' },
        parent: {
          constraint: 'users_email_key',
          table: 'users',
          detail: 'Key (email)=(ann@example.com)',
        },
      }),
    );
    testMatch.like(sequelize.params, {
      constraint: 'users_email_key',
      table: 'users',
      fields: ['email'],
    });
    assert.ok(!JSON.stringify(sequelize.params).includes('ann@'));
    const mongo = map(
      libraryError('MongoServerError', {
        code: 11000,
        message:
          'E11000 duplicate key error collection: shop.users index: ux_email dup key: { email: "ann@example.com" }',
        keyPattern: { email: 1 },
        keyValue: { email: 'ann@example.com' },
      }),
    );
    testMatch.like(mongo.params, { index: 'ux_email', fields: ['email'] });
    assert.ok(!JSON.stringify(mongo.params).includes('ann@'));
    // Only a taken key names fields: a failed foreign key does not.
    const foreign = map(
      libraryError('SequelizeForeignKeyConstraintError', {
        fields: ['user_id'],
        parent: { table: 'orders' },
      }),
    );
    assert.equal(foreign.params['fields'], undefined);
    assert.equal(foreign.params['table'], undefined);
  });
});
